import { z } from "zod";
import { isAllowedSourceUrl } from "../source-url.ts";
import { readAnswer, readJson } from "./wire.mts";

// All routing is set on the server, separate from the read-only monitoring connector.
export function workersSettings(env: Record<string, string | undefined>) {
  const address = env.ARCHESTRA_WORKERS_URL?.trim();
  const key = env.ARCHESTRA_WORKERS_KEY?.trim();
  const modelId = env.ARCHESTRA_WORKERS_MODEL_ID?.trim();
  if (!address || !key || !z.uuid().safeParse(modelId).success || !isAllowedSourceUrl(address)) return null;
  const url = new URL(address);
  const agentId = /^\/v2\/a2a\/([^/]+)\/?$/.exec(url.pathname)?.[1];
  if (!agentId || !z.uuid().safeParse(agentId).success || url.search || url.hash) return null;
  return { endpoint: `${url.origin}/v2/a2a/${agentId}`, origin: url.origin, agentId, modelId, key };
}

export type WorkersSettings = NonNullable<ReturnType<typeof workersSettings>>;
export class NotSentError extends Error {}
export class RoutingError extends NotSentError {}

// A2A does not accept a caller-selected model. Check the actual pinned agent before any user text
// leaves Live OS. An unknown schema, a pool, a deployment default or an auto-router means no send.
const pin = z.object({
  id: z.uuid(), agentType: z.literal("agent"), modelId: z.uuid(),
  resolvedLlmModelName: z.string().regex(/^workers(?: combo)?$/i),
  modelPoolId: z.null(), autoRouterId: z.null(), runtime: z.null(),
});
const card = z.object({ capabilities: z.object({ streaming: z.boolean() }) });

async function capabilities(settings: WorkersSettings, signal: AbortSignal) {
  const { origin, agentId, endpoint, key, modelId } = settings;
  async function get(url: string, authorization: string) {
    const response = await fetch(url, {
      headers: { Accept: "application/json", Authorization: authorization },
      cache: "no-store", redirect: "error", signal,
    });
    if (!response.ok) { await response.body?.cancel(); throw new NotSentError(); }
    return readJson(response.body);
  }
  const agent = pin.safeParse(await get(`${origin}/api/agents/${agentId}`, key));
  if (!agent.success || agent.data.id !== agentId || agent.data.modelId !== modelId) throw new RoutingError();
  const info = card.safeParse(await get(`${endpoint}/.well-known/agent-card.json`, `Bearer ${key}`));
  if (!info.success) throw new NotSentError();
  return info.data.capabilities;
}

/** For the operator: which tools this agent can really use. Sends no message. */
export async function agentTools({ origin, agentId, key }: WorkersSettings) {
  const response = await fetch(`${origin}/api/agents/${agentId}`, { headers: { Accept: "application/json", Authorization: key }, redirect: "error", signal: AbortSignal.timeout(15_000) });
  if (!response.ok) { await response.body?.cancel(); throw new NotSentError(); }
  const agent = z.object({ accessAllTools: z.boolean(), accessAllSubagents: z.boolean(), tools: z.array(z.object({ name: z.string() })) }).parse(await readJson(response.body));
  return { all: agent.accessAllTools, subagents: agent.accessAllSubagents, count: agent.tools.length, names: agent.tools.map((t) => t.name).sort() };
}

export async function askWorkers(
  settings: WorkersSettings,
  turn: { id: string; text: string; contextId?: string },
  signal: AbortSignal,
  onProgress?: () => void,
) {
  // Only the two metadata GETs are safe to classify as definitely not sent.
  // Once fetch starts the POST, even a network error has an unknown outcome.
  let streaming: boolean;
  try {
    streaming = (await capabilities(settings, signal)).streaming;
    signal.throwIfAborted();
  } catch (error) {
    throw error instanceof RoutingError ? error : new NotSentError();
  }
  const method = streaming ? "SendStreamingMessage" : "SendMessage";
  const started = Date.now();
  const response = await fetch(settings.endpoint, {
    method: "POST", signal, redirect: "error", cache: "no-store",
    headers: {
      Authorization: `Bearer ${settings.key}`, "A2A-Version": "1.0", "Content-Type": "application/json",
      Accept: streaming ? "text/event-stream, application/json" : "application/json",
    },
    body: JSON.stringify({
      jsonrpc: "2.0", id: turn.id, method,
      params: { message: { messageId: turn.id, role: "ROLE_USER", contextId: turn.contextId, parts: [{ text: turn.text }] } },
    }),
  });
  // Never retry a POST on a disconnect or protocol error. A task may have already started.
  const answer = await readAnswer(response, turn.id, onProgress);
  if (turn.contextId && answer.contextId !== turn.contextId) throw new Error("wrong context");
  return { ...answer, method, started };
}
