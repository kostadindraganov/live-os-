import "server-only";
import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { Id } from "@/lib/contract";
import type { ProblemRef } from "@/lib/repair";
import { refSchema } from "../problems";
import { apiJson } from "../auth";
import { scrub } from "../scrub";
import { type Briefing, narrow, wrap } from "./briefing";
import { MAX_INPUT, NeedsApproval, readJson } from "./wire.mts";
import { type WorkersSettings, askWorkers, NotSentError, RoutingError, workersSettings } from "./workers.mts";

export const configuredChat = () => process.env.LIVEOS_DATA_MODE === "mock" ? null : workersSettings(process.env);

// The SDK may know messages, tools and state. This endpoint accepts just the new user text and local ids.
// What he looks at comes only as an id. What is known about it is read here, on the server.
const turn = z.strictObject({
  threadId: z.uuid(), runId: z.uuid(), continued: z.boolean(), text: z.string().trim().max(MAX_INPUT),
  nodeId: Id.optional(), problem: refSchema.optional(), explain: z.literal(true).optional(),
}).refine((t) => !(t.nodeId && t.problem) && (t.explain ? !!(t.problem || t.nodeId) && t.text === "" : t.text !== ""));

// The single-user server holds no transcript. Never accept an upstream context id from a client.
const contexts = new Map<string, { id: string; expires: number; told?: string }>();
const starts: number[] = [];
let sending = false;
const WINDOW = 60_000;
const TTL = 30 * WINDOW;

export async function chatResponse(request: Request, sessionToken: string, settings: WorkersSettings | null,
  brief?: (nodeId?: string, problem?: ProblemRef) => Promise<Briefing | null>) {
  if (!settings) return apiJson({ error: "unconfigured" }, { status: 503 });
  if (request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() !== "application/json") {
    return apiJson({ error: "json_required" }, { status: 415 });
  }
  const parsed = turn.safeParse(await readJson(request.body, 24_576).catch(() => null));
  if (!parsed.success) return apiJson({ error: "invalid" }, { status: 400 });
  const { threadId, runId, continued, text, nodeId, problem, explain } = parsed.data;
  if (scrub(text) !== text) return apiJson({ error: "looks_like_key" }, { status: 400 });
  const local = createHash("sha256").update(sessionToken).update(threadId).digest("hex");
  const now = Date.now();
  for (const [key, ref] of contexts) if (ref.expires <= now) contexts.delete(key);
  const known = contexts.get(local);
  const contextId = known?.id;
  if (continued !== !!contextId) return apiJson({ error: "new_thread" }, { status: 409 });
  while (starts.length && starts[0]! <= now - WINDOW) starts.shift();
  if (sending || starts.length >= 10) return apiJson({ error: "busy" }, { status: 429 });
  sending = true;
  // Until here nothing was sent, so a refusal does not count against the limit either.
  const briefing = await (async () => brief?.(nodeId, problem))().catch(() => "failed" as const);
  if (briefing === null || briefing === "failed" || (problem && !briefing?.problem)) {
    sending = false;
    if (briefing === "failed") return apiJson({ error: "no_briefing" }, { status: 424 });
    if (problem?.incident) return apiJson({ error: "changed" }, { status: 409 });
    return apiJson({ error: problem ? "problem_gone" : "node_gone" }, { status: 404 });
  }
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
        const answer = await askWorkers(settings, { id: runId, text: briefing ? wrap(briefing, explain ? null : text, known?.told, !known) : text, contextId }, signal, () => {
          receiving = true;
          emit({ type: "STEP_STARTED", stepName });
        });
        signal.throwIfAborted();
        const clean = scrub(answer.text).trim();
        if (clean.includes(settings.key) || /<\/?(?:think|thinking|reasoning)\b/i.test(clean)) throw new Error("unsafe answer");
        if (receiving) emit({ type: "STEP_FINISHED", stepName });
        if (!contextId && contexts.size >= 32) contexts.delete(contexts.keys().next().value!);
        contexts.set(local, { id: answer.contextId, expires: Date.now() + TTL, told: briefing && !narrow(briefing, explain ? null : text) ? briefing.digest : known?.told });
        emit({ type: "TEXT_MESSAGE_START", messageId, role: "assistant" });
        emit({ type: "TEXT_MESSAGE_CONTENT", messageId, delta: clean });
        emit({ type: "TEXT_MESSAGE_END", messageId });
        // A successful explanation can offer actions on the original incident only. Model text is never a command.
        const ref = explain && briefing?.problem;
        const result = ref ? { problem: { kind: ref.kind, id: ref.id, incident: ref.incident, repairable: ref.repairable } } : undefined;
        emit({ type: "RUN_FINISHED", threadId, runId, result });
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
