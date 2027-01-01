import { afterEach, describe, expect, it, vi } from "vitest";
import { WorkersAgent } from "@/components/chat/workers-agent";
import { chatResponse } from "@/server/chat/turn";
import { NeedsApproval, readAnswer } from "@/server/chat/wire.mts";
import { askWorkers, RoutingError, workersSettings } from "@/server/chat/workers.mts";

const agentId = crypto.randomUUID();
const modelId = crypto.randomUUID();
const requestId = crypto.randomUUID();
const contextId = crypto.randomUUID();
const env = {
  ARCHESTRA_WORKERS_URL: `https://workers.invalid/v2/a2a/${agentId}`,
  ARCHESTRA_WORKERS_KEY: crypto.randomUUID(), ARCHESTRA_WORKERS_MODEL_ID: modelId,
};
const config = workersSettings(env)!;
const pin = { id: agentId, modelId, resolvedLlmModelName: "Tier1", agentType: "agent", autoRouterId: null, modelPoolId: null, runtime: null };
const event = (result: unknown) => ({ jsonrpc: "2.0", id: requestId, result });
const message = (text: string) => ({ role: "ROLE_AGENT", contextId, parts: [{ text }] });
const artifact = (text: string) => ({ name: "agent-response", parts: [{ text }] });
const update = (text: string, extra = {}) => event({ artifactUpdate: { contextId, artifact: artifact(text), ...extra } });
const status = (state: string, msg?: ReturnType<typeof message>, extra = {}) =>
  event({ statusUpdate: { contextId, status: { state: `TASK_STATE_${state}`, message: msg }, ...extra } });
function stream(...events: unknown[]) {
  const body = events.map((e) => `: keep-alive\r\n\r\ndata: ${JSON.stringify(e)}\r\n\r\n`).join("");
  const bytes = new TextEncoder().encode(body);
  return new Response(new ReadableStream({
    start(c) {
      // Even a split in the middle of a Cyrillic character or a field separator must be harmless.
      for (let i = 0; i < bytes.length; i += 3) c.enqueue(bytes.slice(i, i + 3));
      c.close();
    },
  }), { headers: { "Content-Type": "text/event-stream; charset=utf-8" } });
}
const turn = { id: requestId, text: "Какво да проверя?" };
const request = (body: unknown) => new Request("https://app.invalid/api/chat", {
  method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
});
const input = () => ({ text: turn.text, runId: requestId, threadId: crypto.randomUUID(), continued: false });
afterEach(() => { vi.unstubAllGlobals(); });

describe("Archestra wire, not simulated typing", () => {
  it("a single JSON message is a final answer, not a stream", async () => {
    const result = await readAnswer(Response.json(event({ message: message("Готово.") })), requestId);
    expect(result).toMatchObject({ text: "Готово.", contextId, metrics: { type: "application/json", first: null, updates: 0 } });
  });

  it("a completed task exposes only the answer, never files or other artifacts", async () => {
    const task = { contextId, status: { state: "TASK_STATE_COMPLETED" }, artifacts: [
      { name: "debug", parts: [{ text: "do not show" }] }, { name: "agent-response", parts: [{ text: "От" }, { text: "говор" }, { url: "https://example.invalid" }] },
    ] };
    expect((await readAnswer(Response.json(event({ task })), requestId)).text).toBe("Отговор");
  });

  it("SSE split across bytes: count only drafts, replace them with the sealed answer exactly once", async () => {
    const firstText = vi.fn();
    const answer = await readAnswer(stream(
      event({ task: { contextId, status: { state: "TASK_STATE_SUBMITTED" } } }), status("WORKING"),
      update("Ста"), update("ро", { append: true }), update("Ново", { lastChunk: true }), status("COMPLETED", message("Ново")),
    ), requestId, firstText);
    expect(answer).toMatchObject({ text: "Ново", contextId, metrics: { type: "text/event-stream", updates: 2 } });
    expect(firstText).toHaveBeenCalledOnce();
  });

  it("status and keep-alive events alone do not imply incremental text", async () => {
    const answer = await readAnswer(stream(status("WORKING"), update("Да", { lastChunk: true }), status("COMPLETED")), requestId);
    expect(answer.metrics.updates).toBe(0);
  });

  it("counts legacy non-final text but uses the final agent message, not an echo", async () => {
    const answer = await readAnswer(stream(status("WORKING", message("Да"), { final: false }), status("COMPLETED", message("Да."), { final: true })), requestId);
    expect(answer).toMatchObject({ text: "Да.", metrics: { updates: 1 } });
  });

  it("never approves on behalf of a user", async () => {
    await expect(readAnswer(stream(status("INPUT_REQUIRED")), requestId)).rejects.toBeInstanceOf(NeedsApproval);
  });

  it.each([
    ["disconnect", () => stream(update("Част"))],
    ["seal without completion", () => stream(update("Част", { lastChunk: true }))],
    ["failed task", () => stream(status("FAILED", message("internal")))],
    ["HTTP 200 RPC error", () => Response.json({ jsonrpc: "2.0", id: requestId, error: { code: -32600, message: "internal" } })],
    ["wrong request", () => Response.json({ ...event({ message: message("X") }), id: "not-our-call" })],
    ["different context", () => stream(update("X"), event({ message: { ...message("X"), contextId: "other" } }))],
    ["untrusted role", () => Response.json(event({ message: { ...message("test"), role: "ROLE_USER" } }))],
    ["html instead of protocol", () => new Response("not json")],
    ["too large", () => Response.json(event({ message: message("a".repeat(32_001)) }))],
  ] as const)("refuses %s", async (_label, sample) => {
    await expect(readAnswer(sample(), requestId)).rejects.toThrow();
  });
});

describe("Tier1 only", () => {
  it("stays off for incomplete settings, wrong routes and public cleartext URLs", () => {
    expect(workersSettings({})).toBeNull();
    expect(workersSettings({ ...env, ARCHESTRA_WORKERS_MODEL_ID: undefined })).toBeNull();
    for (const url of [config.endpoint.replace("https:", "http:"), `${config.endpoint}?model=free`, config.endpoint.replace("v2", "v1"), "https://workers.invalid/"]) {
      expect(workersSettings({ ...env, ARCHESTRA_WORKERS_URL: url })).toBeNull();
    }
  });

  it.each([
    { resolvedLlmModelName: "Free" }, { resolvedLlmModelName: "Workers" }, { resolvedLlmModelName: "Tier1 Backup" }, { resolvedLlmModelName: undefined },
    { modelId: crypto.randomUUID() }, { id: crypto.randomUUID() }, { autoRouterId: "auto" }, { modelPoolId: "pool" }, { runtime: "dedicated" },
  ])("blocks the POST on a changed pin: %j", async (patch) => {
    const fetcher = vi.fn(async () => Response.json({ ...pin, ...patch }));
    vi.stubGlobal("fetch", fetcher);
    await expect(askWorkers(config, turn, new AbortController().signal)).rejects.toBeInstanceOf(RoutingError);
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it.each([true, false])("chooses the advertised method before one POST (streaming=%s)", async (streaming) => {
    const fetcher = vi.fn(async (url: string, init: RequestInit) => {
      expect(init.redirect).toBe("error");
      if (url.endsWith(`/api/agents/${agentId}`)) return Response.json(pin);
      if (url.endsWith("/agent-card.json")) return Response.json({ capabilities: { streaming } });
      expect(url).toBe(config.endpoint);
      expect(init.method).toBe("POST");
      expect(JSON.parse(String(init.body))).toEqual({ jsonrpc: "2.0", id: requestId, method: streaming ? "SendStreamingMessage" : "SendMessage",
        params: { message: { messageId: requestId, role: "ROLE_USER", contextId, parts: [{ text: turn.text }] } } });
      return streaming ? stream(status("COMPLETED", message("Отговор"))) : Response.json(event({ message: message("Отговор") }));
    });
    vi.stubGlobal("fetch", fetcher);
    expect((await askWorkers(config, { ...turn, contextId }, new AbortController().signal)).text).toBe("Отговор");
    expect(fetcher).toHaveBeenCalledTimes(3);
  });

  it("does not switch methods or retry after a broken stream", async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(Response.json(pin))
      .mockResolvedValueOnce(Response.json({ capabilities: { streaming: true } })).mockResolvedValueOnce(stream(update("непълен")));
    vi.stubGlobal("fetch", fetcher);
    await expect(askWorkers(config, turn, new AbortController().signal)).rejects.toThrow("interrupted");
    expect(fetcher).toHaveBeenCalledTimes(3);
  });
});

describe("Live OS boundary", () => {
  const submit = (body: unknown, session = "one", settings: typeof config | null = config) =>
    chatResponse(request(body), session, settings, async () => ({ now: new Date().toISOString(), factory: {} }));

  it.each(["agent network", "agent HTML", "card network", "card HTML", "card HTTP"])(
    "%s failure says not sent and makes zero submissions", async (fault) => {
      let posts = 0;
      vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
        if (init.method === "POST") posts++;
        if (fault.startsWith("card") && url.endsWith(agentId)) return Response.json(pin);
        if (fault.endsWith("network")) throw new TypeError("fixture offline");
        return new Response("<html>unavailable</html>", { status: fault.endsWith("HTTP") ? 503 : 200 });
      });
      const reply = await (await submit(input())).text();
      expect(reply).toContain('"code":"not_sent"');
      expect(reply).not.toMatch(/fixture offline|unavailable|interrupted/);
      expect(posts).toBe(0);
    },
  );

  it("a disconnect during the POST is ambiguous, never retried or classified as not sent", async () => {
    const fn = vi.fn().mockResolvedValueOnce(Response.json(pin))
      .mockResolvedValueOnce(Response.json({ capabilities: { streaming: true } }))
      .mockRejectedValueOnce(new TypeError("disconnect"));
    vi.stubGlobal("fetch", fn);
    const reply = await (await submit(input())).text();
    expect(reply).toContain('"code":"interrupted"');
    expect(fn).toHaveBeenCalledTimes(3);
    expect(fn.mock.calls[2]?.[1]).toMatchObject({ method: "POST" });
  });

  it("distinguishes a key-shaped name without echoing or forwarding it", async () => {
    const fn = vi.fn();
    vi.stubGlobal("fetch", fn);
    const res = await submit({ ...input(), text: "Защо спря archestra-agent-summarizer?" });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "looks_like_key" });
    expect(fn).not.toHaveBeenCalled();
  });

  it("rejects model, endpoint, upstream context, role and tools from the browser, even with valid local ids", async () => {
    const fn = vi.fn();
    vi.stubGlobal("fetch", fn);
    for (const field of ["model", "endpoint", "contextId", "role", "tools", "messages", "factory", "snapshot"]) {
      expect((await submit({ ...input(), [field]: "override" })).status).toBe(400);
    }
    expect((await submit({ ...input(), text: " " })).status).toBe(400);
    expect((await submit({ ...input(), text: "a".repeat(24000) })).status).toBe(400);
    expect((await submit(input(), "one", null)).status).toBe(503);
    expect(fn).not.toHaveBeenCalled();
  });

  it("streams AG-UI to the actual SDK, without user history, upstream ids or interim text", async () => {
    const prompt = input();
    const wire: string[] = [];
    const fetcher = vi.fn(async (url: string, init: RequestInit): Promise<Response> => {
      if (url === "/api/chat") {
        const body = JSON.parse(String(init.body));
        expect(Object.keys(body).sort()).toEqual(["continued", "runId", "text", "threadId"]);
        const response = await submit(body);
        const copy = await response.clone().text();
        expect(copy).not.toContain(contextId);
        expect(copy).not.toContain("draft-only");
        expect(copy).not.toContain(config.key);
        wire.push(copy);
        return response;
      }
      if (url.endsWith(`/api/agents/${agentId}`)) return Response.json(pin);
      if (url.endsWith("/agent-card.json")) return Response.json({ capabilities: { streaming: true } });
      const rpc = JSON.parse(String(init.body));
      expect(rpc.params.message.contextId).toBe(wire.length ? contextId : undefined);
      return stream(...[update("draft-only"), update("Завършен отговор", { lastChunk: true }), status("COMPLETED")].map(e => ({ ...e, id: rpc.id })));
    });
    vi.stubGlobal("fetch", fetcher);
    const first = vi.fn();
    for (const continued of [false, true]) {
      const agent = new WorkersAgent(prompt.threadId, "test", continued);
      expect(await agent.ask(prompt.text, first)).toEqual({ answer: "Завършен отговор", problem: undefined });
    }
    expect(first).toHaveBeenCalledTimes(2);
    expect(wire).toHaveLength(2);
    expect(wire[0]!.match(/TEXT_MESSAGE_CONTENT/g)).toHaveLength(1);
    expect((await submit({ ...prompt, continued: true }, "another session")).status).toBe(409);
  });
});
