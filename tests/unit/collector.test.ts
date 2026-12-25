import { mkdtempSync, writeFileSync } from "node:fs";
import { type IncomingMessage, type Server, createServer } from "node:http";
import { type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Collector, POLL_MS } from "../../collector/collector.mts";
import { type Config, isPrivateHost, readConfig } from "../../collector/config.mts";
import { outline, readEvents } from "../../collector/readers.mts";
import { serve } from "../../collector/server.mts";
import { FeedKeeper, SnapshotKeeper } from "@/server/keepers";
import { stateOf } from "@/lib/state";

const READ_KEY = "r".repeat(40);
const T0 = Date.parse("2026-12-25T10:00:00Z");
const ago = (minutes: number) => new Date(T0 - minutes * 60_000).toISOString();
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const CANARY = "LEAK-CANARY";

/** Fakes that answer in the shapes of the published API definitions, extra private fields included. */
type Answer = { status?: number; body?: unknown; raw?: string; type?: string };
let routes: Record<string, (req: IncomingMessage, body: string) => Answer>;
let seen: { method: string; path: string; auth: string | undefined; body: string }[];
let fake: Server;
let base: string;

const agent = (n: number, name: string, extra: object = {}) => ({
  id: uuid(n), name, agentType: "agent", scope: "org", toolsCount: 6, lastUsedAt: ago(5), systemPrompt: CANARY, authorEmail: CANARY, tools: [], ...extra,
});
const catalog = (n: number, name: string, extra: object = {}) => ({
  id: uuid(n), name, serverType: "remote", scope: "org", toolCount: 41, serverUrl: CANARY, localConfig: { environment: CANARY }, ...extra,
});
const install = (catalogId: number, extra: object = {}) => ({
  id: uuid(900 + catalogId), catalogId: uuid(catalogId), localInstallationStatus: "success", localInstallationError: CANARY,
  oauthRefreshError: null, reinstallRequired: false, lastUsedAt: ago(9), environmentValues: { TOKEN: CANARY }, ...extra,
});
const event = (n: number, extra: object = {}) => ({ id: `e${n}`, channel: "alerts", level: "critical", title: `Аларма ${n}`, created_at: ago(n), ...extra });
let events: unknown;
let notifyStatus: unknown;

const mcp = (sse: boolean) => (req: IncomingMessage, body: string): Answer => {
  const call = JSON.parse(body) as { id?: number; method: string; params: { name?: string } };
  if (call.id === undefined) return { status: 202, raw: "" };
  const result = call.method === "initialize" ? { protocolVersion: "2025-06-18", capabilities: {}, serverInfo: {} }
    : { content: [{ type: "text", text: JSON.stringify(call.params.name === "events" ? events : notifyStatus) }] };
  const reply = { jsonrpc: "2.0", id: call.id, result };
  return sse ? { raw: `event: message\r\ndata: ${JSON.stringify(reply)}\r\n\r\n`, type: "text/event-stream" } : { body: reply };
};

beforeEach(async () => {
  vi.useFakeTimers({ now: T0, toFake: ["Date"] });
  seen = [];
  events = { events: [event(1), event(2, { channel: "reports", level: "info", title: "Доклад" })] };
  notifyStatus = { ok: true };
  routes = {
    "/arch/api/agents": (req) => {
      const offset = Number(new URL(req.url!, "http://x").searchParams.get("offset"));
      const all = [...Array.from({ length: 101 }, (_, i) => agent(i + 1, `Агент ${i + 1}`)), agent(200, "Coding gateway", { agentType: "mcp_gateway", scope: "team" })];
      return { body: { data: all.slice(offset, offset + 100), pagination: { hasNext: offset + 100 < all.length } } };
    },
    "/arch/api/internal_mcp_catalog": () => ({ body: [catalog(1, "GitHub"), catalog(2, "hindsight-mcp"), catalog(3, "Gmail"), catalog(4, "Never installed"), catalog(5, "Built in", { serverType: "builtin" }), catalog(6, "Half")] }),
    "/arch/api/mcp_server": () => ({ body: [
      install(1), install(2), install(3, { oauthRefreshError: "refresh_failed", oauthRefreshErrorMessage: CANARY }),
      install(6), install(6, { localInstallationStatus: "error" }),
    ] }),
    "/router/v1/models": () => ({ body: { object: "list", data: [
      { id: "Free", owned_by: "combo" }, { id: "Workers", owned_by: "combo" },
      ...Array.from({ length: 300 }, (_, i) => ({ id: `ocg/m${i}`, owned_by: i % 2 ? "ocg" : "glm" })),
    ] } }),
    "/cool/api/v1/resources": () => ({ body: [
      { uuid: "a1b2c3d4", name: "Live OS", type: "application", status: "running:healthy", manual_webhook_secret_github: CANARY },
      { uuid: "b1b2c3d4", name: "Kaneo", type: "service", status: "exited:unhealthy" },
      { uuid: "c1b2c3d4", name: "Postgres", type: "standalone-postgresql", status: "running:unhealthy", postgres_password: CANARY },
      { uuid: "d1b2c3d4", name: "Странно", type: "service", status: "something-new" },
    ] }),
    "/forge/api/v1/agents": (req) => req.url!.includes("page_token")
      ? { body: { data: [{ id: "ag_2", name: "second", description: "Втори", manifest: CANARY }], pagination: { limit: 100 } } }
      : { body: { data: [{ id: "ag_1", name: "first", description: "Първи", manifest: CANARY }], pagination: { limit: 100, next_page_token: "p 2" } } },
    "/notify/mcp": mcp(true),
  };
  fake = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    const path = req.url!.split("?")[0]!;
    seen.push({ method: req.method!, path, auth: req.headers.authorization, body });
    const answer = routes[path]?.(req, body) ?? { status: 404 };
    res.writeHead(answer.status ?? 200, { "content-type": answer.type ?? "application/json" }).end(answer.raw ?? JSON.stringify(answer.body ?? {}));
  });
  await new Promise<void>((resolve) => fake.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(fake.address() as AddressInfo).port}`;
});
afterEach(() => {
  fake.closeAllConnections();
  fake.close();
  vi.useRealTimers();
});

const settings = (extra: Record<string, string> = {}) => ({
  COLLECTOR_READ_KEY: READ_KEY,
  ARCHESTRA_URL: `${base}/arch`, ARCHESTRA_KEY: "key-arch",
  NINEROUTER_URL: `${base}/router/`, NINEROUTER_KEY: "key-router",
  COOLIFY_URL: `${base}/cool`, COOLIFY_KEY: "key-cool",
  TRUEFORGE_URL: `${base}/forge`,
  NOTIFY_URL: `${base}/notify/mcp`, NOTIFY_KEY: "key-notify",
  ...extra,
});
const start = (extra?: Record<string, string>) => {
  const log: string[] = [];
  return { c: new Collector(readConfig(settings(extra)), (line) => log.push(line)), log };
};
interface Doc { generatedAt: string; nodes: Record<string, unknown>[]; links: { from: string; to: string; active: boolean }[]; items: Record<string, unknown>[] }
const status = (c: Collector) => JSON.parse(c.documents!.status) as Doc;
const feed = (c: Collector) => JSON.parse(c.documents!.feed) as Doc;
const find = (c: Collector, id: string) => status(c).nodes.find((n) => n.id === id);
const later = (minutes: number) => vi.setSystemTime(T0 + minutes * 60_000);

describe("collector: what it sends", () => {
  it("is accepted by Live OS without one refused row, and leaks no private field", async () => {
    const { c } = start();
    await c.cycle();
    expect(c.problems).toEqual([]);
    const snapshot = new SnapshotKeeper();
    const messages = new FeedKeeper();
    expect(snapshot.ingest(status(c), Date.now())).toBe(true);
    expect(messages.ingest(feed(c), Date.now())).toBe(true);
    expect([snapshot.rejected, messages.rejected]).toEqual([0, 0]);
    expect(c.documents!.status + c.documents!.feed).not.toMatch(/LEAK-CANARY|key-(arch|router|cool|notify)/);

    const view = snapshot.view().nodes;
    const kinds = (parent: string, kind: string) => view.filter((n) => n.parentId === parent && n.kind === kind).length;
    expect(kinds("archestra", "agent")).toBe(101); // both pages
    expect(kinds("archestra", "service")).toBe(1);
    expect(kinds("archestra", "mcp")).toBe(5); // not the one never installed
    expect(view.filter((n) => n.parentId === "ninerouter").map((n) => n.label).sort()).toEqual(["Free", "Workers", "glm", "ocg"]);
    expect(kinds("trueforge", "agent")).toBe(2);
    for (const id of ["archestra", "ninerouter", "coolify", "trueforge", "ops-scripts"]) expect(stateOf(view.find((n) => n.id === id)!, Date.now()), id).toBe("ok");
    expect(view.find((n) => n.id === "brain")!.observedAt).toBeNull(); // not read, so not claimed
  });

  it("only reads: GET everywhere, and two named tools at Notify", async () => {
    const { c } = start();
    await c.cycle();
    expect(new Set(seen.filter((r) => r.path !== "/notify/mcp").map((r) => r.method))).toEqual(new Set(["GET"]));
    const calls = seen.filter((r) => r.path === "/notify/mcp").map((r) => JSON.parse(r.body) as { method: string; params: { name?: string } });
    expect(calls.map((r) => r.params.name ?? r.method)).toEqual(["initialize", "notifications/initialized", "get_status", "events"]);
    expect(seen.find((r) => r.path === "/arch/api/agents")!.auth).toBe("key-arch"); // no "Bearer" there
    expect(seen.find((r) => r.path === "/cool/api/v1/resources")!.auth).toBe("Bearer key-cool");
  });

  it("MCP servers: tools, scope, health, and the system each one leads to", async () => {
    const { c } = start();
    await c.cycle();
    const mcpRow = (n: number) => find(c, `archestra/mcp/${uuid(n)}`)!;
    expect(mcpRow(1)).toMatchObject({ label: "GitHub", state: "ok", toolsCount: 41, scope: "org", lastUsedAt: ago(9) });
    expect(mcpRow(3)).toMatchObject({ state: "blocked", blockedReason: expect.stringContaining("изтекъл") });
    expect(mcpRow(6)).toMatchObject({ state: "ok", issues: 1 }); // one of two copies is broken
    expect(status(c).links).toEqual([{ from: "archestra", to: "brain", active: false }]);
  });

  it("Coolify: a stopped app is blocked, an unknown status is not guessed, a planned stop is left out", async () => {
    const { c } = start();
    await c.cycle();
    expect(find(c, "coolify/app/b1b2c3d4")).toMatchObject({ state: "blocked" });
    expect(find(c, "coolify/app/c1b2c3d4")).toMatchObject({ state: "ok", issues: 1, kind: "store" });
    expect(find(c, "coolify/app/d1b2c3d4")).toBeUndefined();
    const quiet = start({ COLLECTOR_QUIET: "coolify/app/b1b2c3d4" }).c;
    await quiet.cycle();
    expect(find(quiet, "coolify/app/b1b2c3d4")).toBeUndefined();
  });

  it("active means used since the last look, once", async () => {
    const { c } = start();
    const id = `archestra/mcp/${uuid(2)}`;
    await c.cycle();
    expect(status(c).nodes.some((n) => n.active)).toBe(false);
    routes["/arch/api/mcp_server"] = () => ({ body: [install(1), install(2, { lastUsedAt: ago(-0.5) })] });
    later(1);
    await c.cycle();
    expect(status(c).nodes.filter((n) => n.active).map((n) => n.id)).toEqual(["archestra", id]);
    expect(status(c).links).toEqual([{ from: "archestra", to: "brain", active: true }]);
    later(2);
    await c.cycle();
    expect(status(c).nodes.some((n) => n.active)).toBe(false);
  });
});

describe("collector: when something cannot be read", () => {
  const run = async (c: Collector, from: number, to: number) => {
    for (let m = from; m <= to; m++) { later(m); await c.cycle(); }
  };

  it("a silent system: old rows age, it is stopped after 3 misses, then recovers", async () => {
    const { c, log } = start();
    await c.cycle();
    routes["/cool/api/v1/resources"] = () => ({ status: 502, body: { error: CANARY } });
    await run(c, 1, 2);
    expect(find(c, "coolify")).toMatchObject({ state: "ok", observedAt: ago(0) });
    await run(c, 3, 4);
    expect(find(c, "coolify")).toMatchObject({ state: "blocked", blockedReason: "Не отговаря на събирача.", observedAt: ago(-4) });
    expect(find(c, "coolify/app/a1b2c3d4")).toMatchObject({ observedAt: ago(0) }); // kept, with its real age
    expect(feed(c).items.filter((i) => String(i.id).startsWith("collector/"))).toMatchObject([{ channel: "alerts", title: "Няма данни от Coolify", occurredAt: ago(-1) }]);
    delete routes["/cool/api/v1/resources"];
    routes["/cool/api/v1/resources"] = () => ({ body: [] });
    await run(c, 5, 5);
    expect(find(c, "coolify")).toMatchObject({ state: "ok", observedAt: ago(-5) });
    expect(log).toEqual(["[collector] coolify: unreachable, answered 502", "[collector] coolify: works again"]);
  });

  it("a refused key is our problem, not a stopped system", async () => {
    const { c } = start();
    await c.cycle();
    for (const path of ["agents", "internal_mcp_catalog", "mcp_server"]) routes[`/arch/api/${path}`] = () => ({ status: 403 });
    await run(c, 1, 5);
    expect(find(c, "archestra")).toMatchObject({ state: "ok", observedAt: ago(0) });
    const view = new SnapshotKeeper();
    view.ingest(status(c), Date.now());
    expect(stateOf(view.view().nodes.find((n) => n.id === "archestra")!, Date.now())).toBe("unknown");
    expect(feed(c).items.filter((i) => String(i.body).includes("отказва ключа"))).toHaveLength(2);
  });

  it("when nothing answers it is blind, and calls no system stopped", async () => {
    const { c } = start();
    await c.cycle();
    routes = {};
    fake.closeAllConnections();
    await new Promise((resolve) => fake.close(resolve));
    await run(c, 1, 5);
    expect(c.problems).toHaveLength(6);
    expect(status(c).nodes.filter((n) => n.state === "blocked" && !String(n.id).includes("/"))).toEqual([]);
  });

  it("another shape is an error, not an empty list", async () => {
    routes["/arch/api/agents"] = () => ({ body: { data: { nope: 1 }, pagination: {} } });
    routes["/router/v1/models"] = () => ({ body: { data: [] } });
    routes["/cool/api/v1/resources"] = () => ({ raw: "<html>login</html>" });
    const { c } = start();
    await c.cycle();
    expect(c.problems).toEqual([{ name: "archestra-agents", trouble: "unreadable" }, { name: "ninerouter", trouble: "unreadable" }, { name: "coolify", trouble: "unreadable" }]);
  });

  it("without Notify every channel says so, and earlier messages stay", async () => {
    const { c } = start();
    await c.cycle();
    expect(feed(c).items.map((i) => i.id)).toEqual(["notify/e1", "notify/e2"]);
    events = { events: [event(3, { title: undefined })] };
    await run(c, 1, 1);
    expect(feed(c).items.map((i) => [i.channel, i.title])).toEqual([
      ["alerts", "Notify не се чете"], ["reports", "Notify не се чете"], ["learning", "Notify не се чете"], ["alerts", "Аларма 1"], ["reports", "Доклад"],
    ]);
    const { c: without } = start({ NOTIFY_URL: "" });
    await without.cycle();
    expect(feed(without).items.map((i) => i.title)).toEqual(Array(3).fill("Notify още не е свързан"));
  });

  it("a restart keeps the rows of a system that is down, and time still grows", async () => {
    const STATE_DIRECTORY = mkdtempSync(join(tmpdir(), "collector-"));
    const first = start({ STATE_DIRECTORY }).c;
    await first.cycle();
    routes["/cool/api/v1/resources"] = () => ({ status: 503 });
    const second = start({ STATE_DIRECTORY }).c;
    await second.cycle();
    expect(find(second, "coolify/app/a1b2c3d4")).toMatchObject({ observedAt: ago(0) });
    expect(Date.parse(status(second).generatedAt)).toBeGreaterThan(Date.parse(status(first).generatedAt));
    writeFileSync(join(STATE_DIRECTORY, "state.json"), "{broken");
    const { c, log } = start({ STATE_DIRECTORY });
    await c.cycle();
    expect(log[0]).toContain("unreadable, starting empty");
  });
});

describe("collector: Notify events", () => {
  it("reads the usual names, plain JSON answers and server-sent ones", async () => {
    routes["/notify/mcp"] = mcp(false);
    events = [{ event_id: 7, topic: "Учене", message: "Ново правило", timestamp: T0 / 1000 }];
    const { c } = start();
    await c.cycle();
    expect(feed(c).items).toEqual([
      { id: "notify/7", channel: "learning", level: "info", title: "Ново правило", source: "Notify", occurredAt: ago(0) },
    ]);
  });

  it("reads the real Notify shape: type decides the channel", () => {
    const items = readEvents({ events: [
      { id: "a1", ts: T0 / 1000, type: "info", source: "Ops", title: "Доклад", body: "Готово" },
      { id: "a2", ts: T0 / 1000, type: "approval_request", source: "Agent", title: "Трябва инструмент", body: "" },
      { id: "a3", ts: T0 / 1000, type: "bot_stuck", source: "Agent", title: "Заседна", body: "" },
    ] });
    expect(items.map((i) => [i.channel, i.level])).toEqual([
      ["reports", "info"], ["alerts", "attention"], ["alerts", "blocked"],
    ]);
    expect(() => readEvents({ events: [{ id: "a4", ts: T0 / 1000, type: "mystery", title: "?" }] })).toThrow("another shape");
  });

  it("never drops an event in silence", () => {
    for (const broken of [{}, event(1, { created_at: "yesterday" }), event(1, { channel: "new-channel", level: "info" }), event(1, { id: "" }), null]) {
      expect(() => readEvents([event(2), broken]), JSON.stringify(broken)).toThrow("another shape");
    }
    expect(() => readEvents({ hello: 1 })).toThrow("another shape");
    expect(readEvents([event(1, { channel: "ops" })])[0]).toMatchObject({ channel: "alerts", level: "blocked" });
  });

  it("the probe shows names and types, never values", () => {
    expect(outline({ events: [{ id: CANARY, at: 3, x: null }] })).toEqual({ events: [{ id: "string", at: "number", x: "null" }] });
  });
});

describe("collector: address and access", () => {
  it("answers only a read with the right key", async () => {
    const { c } = start();
    const server = serve(c, READ_KEY);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const at = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const get = (path: string, key?: string, method = "GET") => fetch(at + path, { method, headers: key ? { Authorization: `Bearer ${key}` } : {} });
    try {
      expect((await get("/health")).status).toBe(503);
      expect((await get("/status", READ_KEY)).status).toBe(503);
      await c.cycle();
      expect(await (await get("/health")).json()).toEqual({ ok: true });
      for (const path of ["/status", "/feed", "/", "/state.json"]) {
        expect((await get(path)).status, path).toBe(401);
        expect((await get(path, `${READ_KEY}x`)).status, path).toBe(401);
      }
      expect((await get("/", READ_KEY)).status).toBe(404);
      expect((await get("/status", READ_KEY, "POST")).status).toBe(405);
      expect(await (await get("/status", READ_KEY)).text()).toBe(c.documents!.status);
      expect(await (await get("/feed", READ_KEY)).text()).toBe(c.documents!.feed);
      vi.setSystemTime(T0 + 4 * POLL_MS);
      expect((await get("/health")).status).toBe(503); // the loop stopped
    } finally {
      server.closeAllConnections();
      server.close();
    }
  });

  it("refuses unsafe settings", () => {
    const bad = (extra: Record<string, string>) => () => readConfig(settings(extra));
    expect(bad({ COLLECTOR_HOST: "0.0.0.0" })).toThrow("COLLECTOR_HOST");
    expect(bad({ COLLECTOR_HOST: "8.8.8.8" })).toThrow("COLLECTOR_HOST");
    expect(bad({ COLLECTOR_READ_KEY: "short" })).toThrow("32");
    expect(bad({ COOLIFY_URL: "http://coolify.example.com" })).toThrow("https");
    expect(bad({ COOLIFY_URL: "https://user:pass@coolify.example.com" })).toThrow("must not carry a key");
    expect(bad({ COOLIFY_KEY: "" })).toThrow("COOLIFY_KEY is missing");
    expect(bad({ COOLIFY_KEY: READ_KEY })).toThrow("must differ");
    expect(["100.64.0.1", "100.128.0.1", "172.32.0.1", "192.168.1.5", "localhost"].map(isPrivateHost)).toEqual([true, false, false, true, true]);
    const file = join(mkdtempSync(join(tmpdir(), "key-")), "k");
    writeFileSync(file, "from-file\n");
    const config: Config = readConfig(settings({ COOLIFY_KEY_FILE: file }));
    expect(config.targets.coolify!.key).toBe("from-file");
  });

  it("does not follow a redirect with the key", async () => {
    routes["/cool/api/v1/resources"] = () => ({ status: 302 });
    const { c } = start();
    await c.cycle();
    expect(c.problems).toEqual([{ name: "coolify", trouble: "unreadable" }]);
  });
});
