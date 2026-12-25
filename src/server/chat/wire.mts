import { z } from "zod";

// Parse only the public answer. Do not forward a provider frame, status text, tool call or file.
export const MAX_REPLY_BYTES = 1_048_576;
export const MAX_TEXT = 32_000;
export const MAX_INPUT = 4_000;

export async function* chunks(body: ReadableStream<Uint8Array> | null, limit: number) {
  if (!body) throw new Error("empty");
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const reader = body.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      limit -= value.byteLength;
      if (limit < 0) throw new Error("size");
      yield decoder.decode(value, { stream: true });
    }
    yield decoder.decode();
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

export async function readJson(body: ReadableStream<Uint8Array> | null, max = MAX_REPLY_BYTES): Promise<unknown> {
  let raw = "";
  for await (const chunk of chunks(body, max)) raw += chunk;
  return JSON.parse(raw);
}

// Handle a split UTF-8 character, split CRLF, comments, and multi-line data fields.
async function* sse(body: Response["body"]) {
  let buffer = "";
  for await (const text of chunks(body, MAX_REPLY_BYTES)) {
    buffer += text;
    for (;;) {
      const end = /\r?\n\r?\n/.exec(buffer);
      if (!end) break;
      const data = buffer.slice(0, end.index).split(/\r?\n/)
        .filter((line) => line.startsWith("data:")).map((line) => line.slice(5).replace(/^ /, "")).join("\n");
      buffer = buffer.slice(end.index + end[0].length);
      if (data) yield JSON.parse(data) as unknown;
    }
  }
  // EOF is not a successful task. Only a complete terminal event is accepted below.
}

const id = z.string().min(1).max(160);
const parts = z.array(z.object({ text: z.string().max(MAX_TEXT).optional() })).max(100);
const message = z.object({ role: z.string(), parts, contextId: id.optional() });
const status = z.object({ state: z.string(), message: message.optional() });
const artifact = z.object({ name: z.string().optional(), parts });
const frame = z.object({
  jsonrpc: z.literal("2.0"),
  id,
  error: z.never().optional(), // Archestra may return a JSON-RPC error with HTTP 200.
  result: z.object({
    message: message.optional(),
    task: z.object({ status, contextId: id.optional(), artifacts: z.array(artifact).optional() }).optional(),
    statusUpdate: z.object({ status, contextId: id.optional(), final: z.boolean().optional() }).optional(),
    artifactUpdate: z.object({ artifact, append: z.boolean().optional(), lastChunk: z.boolean().optional(), contextId: id.optional() }).optional(),
  }),
});
const textOf = (p: z.infer<typeof parts>) => p.map((part) => part.text ?? "").join("");
const answerOf = (m?: z.infer<typeof message>) => m?.role === "ROLE_AGENT" ? textOf(m.parts) : "";

export class NeedsApproval extends Error {}

/** Upstream sends best-effort drafts, then a replacement containing the authoritative text.
 * Never publish drafts: a draft can contain private reasoning or a secret split across frames.
 * Measure them without retaining their text. No artificial chunks and no automatic resubmission.
 */
export async function readAnswer(response: Response, requestId: string, onProgress?: () => void) {
  const type = response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
  if (!response.ok || (type !== "text/event-stream" && type !== "application/json")) {
    await response.body?.cancel();
    throw new Error("response");
  }
  const frames = type === "text/event-stream" ? sse(response.body) : [await readJson(response.body)];
  let contextId: string | undefined;
  let sealed = "";
  let updates = 0;
  let first: number | null = null;
  let last: number | null = null;
  function progress() {
    last = Date.now();
    if (++updates === 1) { first = last; onProgress?.(); }
  }
  function done(text: string) {
    if (!text.trim() || text.length > MAX_TEXT || !contextId) throw new Error("incomplete");
    return { text, contextId, metrics: { type, updates, first, last, finished: Date.now() } };
  }
  for await (const raw of frames) {
    const event = frame.safeParse(raw);
    if (!event.success || event.data.id !== requestId) throw new Error("protocol");
    const { task, statusUpdate, artifactUpdate, message } = event.data.result;
    if ([task, statusUpdate, artifactUpdate, message].filter(Boolean).length !== 1) throw new Error("shape");
    const next = task?.contextId ?? statusUpdate?.contextId ?? artifactUpdate?.contextId ?? message?.contextId;
    if (contextId && next && contextId !== next) throw new Error("context");
    contextId ??= next;
    if (message) return done(answerOf(message));
    if (artifactUpdate) {
      if (artifactUpdate.artifact.name !== "agent-response") continue;
      const content = textOf(artifactUpdate.artifact.parts);
      // With A2A-Version: 1.0 Archestra seals with lastChunk + REPLACE, never a new delta.
      if (artifactUpdate.lastChunk && !artifactUpdate.append) sealed = content;
      else if (content.trim()) progress();
      continue;
    }
    const state = (task ?? statusUpdate)!.status;
    switch (state.state) {
      case "TASK_STATE_SUBMITTED": break;
      case "TASK_STATE_WORKING":
        if (statusUpdate?.final === false && answerOf(state.message).trim()) progress();
        break;
      case "TASK_STATE_COMPLETED": {
        const final = task?.artifacts?.find((a) => a.name === "agent-response");
        return done((final && textOf(final.parts)) || sealed || answerOf(state.message));
      }
      case "TASK_STATE_INPUT_REQUIRED": throw new NeedsApproval();
      default: throw new Error("not completed");
    }
  }
  throw new Error("interrupted");
}
