import "server-only";
import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { apiJson } from "../auth";
import { scrub } from "../scrub";
import { MAX_INPUT, NeedsApproval, readJson } from "./wire.mts";
import { type WorkersSettings, askWorkers, NotSentError, RoutingError, workersSettings } from "./workers.mts";

export const configuredChat = () => process.env.LIVEOS_DATA_MODE === "mock" ? null : workersSettings(process.env);

// The SDK may know messages, tools and state. This endpoint accepts just the new user text and local ids.
const turn = z.strictObject({
  threadId: z.uuid(), runId: z.uuid(), continued: z.boolean(), text: z.string().trim().min(1).max(MAX_INPUT),
});

// The single-user server holds no transcript. Never accept an upstream context id from a client.
const contexts = new Map<string, { id: string; expires: number }>();
const starts: number[] = [];
let sending = false;
const WINDOW = 60_000;
const TTL = 30 * WINDOW;

export async function chatResponse(request: Request, sessionToken: string, settings: WorkersSettings | null) {
  if (!settings) return apiJson({ error: "unconfigured" }, { status: 503 });
  if (request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() !== "application/json") {
    return apiJson({ error: "json_required" }, { status: 415 });
  }
  const parsed = turn.safeParse(await readJson(request.body, 24_576).catch(() => null));
  if (!parsed.success) return apiJson({ error: "invalid" }, { status: 400 });
  const { threadId, runId, continued, text } = parsed.data;
  if (scrub(text) !== text) return apiJson({ error: "looks_like_key" }, { status: 400 });
  const local = createHash("sha256").update(sessionToken).update(threadId).digest("hex");
  const now = Date.now();
  for (const [key, ref] of contexts) if (ref.expires <= now) contexts.delete(key);
  const contextId = contexts.get(local)?.id;
  if (continued !== !!contextId) return apiJson({ error: "new_thread" }, { status: 409 });
  while (starts.length && starts[0]! <= now - WINDOW) starts.shift();
  if (sending || starts.length >= 10) return apiJson({ error: "busy" }, { status: 429 });
  sending = true;
  starts.push(now);
  const cancel = new AbortController();
  const signal = AbortSignal.any([request.signal, cancel.signal, AbortSignal.timeout(90_000)]);
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const emit = (event: object) => {
        if (!request.signal.aborted && !cancel.signal.aborted) controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
      };
      const messageId = randomUUID();
      const stepName = "answer";
      let receiving = false;
      try {
        emit({ type: "RUN_STARTED", threadId, runId });
        const answer = await askWorkers(settings, { id: runId, text, contextId }, signal, () => {
          receiving = true;
          emit({ type: "STEP_STARTED", stepName });
        });
        signal.throwIfAborted();
        const clean = scrub(answer.text).trim();
        if (clean.includes(settings.key) || /<\/?(?:think|thinking|reasoning)\b/i.test(clean)) throw new Error("unsafe answer");
        if (receiving) emit({ type: "STEP_FINISHED", stepName });
        if (!contextId && contexts.size >= 32) contexts.delete(contexts.keys().next().value!);
        contexts.set(local, { id: answer.contextId, expires: Date.now() + TTL });
        emit({ type: "TEXT_MESSAGE_START", messageId, role: "assistant" });
        emit({ type: "TEXT_MESSAGE_CONTENT", messageId, delta: clean });
        emit({ type: "TEXT_MESSAGE_END", messageId });
        emit({ type: "RUN_FINISHED", threadId, runId });
      } catch (error) {
        const code = error instanceof RoutingError ? "routing" : error instanceof NotSentError ? "not_sent"
          : error instanceof NeedsApproval ? "approval" : "interrupted";
        const message = error instanceof NotSentError ? "Съобщението не е изпратено." : "Не получих завършен отговор.";
        emit({ type: "RUN_ERROR", code, message });
      } finally {
        sending = false;
        if (!cancel.signal.aborted) controller.close();
      }
    },
    cancel() { cancel.abort(); },
  });
  return new Response(stream, { headers: {
    "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "private, no-store, no-transform",
    "X-Accel-Buffering": "no", "Content-Encoding": "identity",
  } });
}
