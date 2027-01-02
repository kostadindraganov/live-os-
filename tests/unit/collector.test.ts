import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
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
import { storageView } from "@/server/storage";
import { catalogueNote } from "@/lib/service-notes";
import { buildTree, STALE_AFTER_MS, stateOf, summarize } from "@/lib/state";
import { Poller } from "@/server/poller";
import { codingStatus, factoryView } from "@/lib/coding";
import { MAX_PEGS } from "@/components/miniature";
import { NARROW, place, WIDE } from "@/lib/layout";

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
const skill = (n: number, extra: object = {}) => ({
  id: uuid(3000 + n), name: `skill-${n}`, description: "Описание", content: CANARY, scope: "org", lastUsedAt: null, lastSyncError: null, authorName: CANARY, ...extra,
});
let rights: Record<string, string[]>;
const event = (n: number, extra: object = {}) => ({ id: `e${n}`, channel: "alerts", level: "critical", title: `Аларма ${n}`, created_at: ago(n), ...extra });
let events: unknown;
let notifyStatus: unknown;

const gatewayTools: Record<string, unknown> = {
  "hindsight__list_documents": { items: [], total: 468 },
  "hindsight__list_tags": { items: [], total: 12 },
  "nocodb__listworkspaces": { list: [{ id: "ws1", title: CANARY }] },
  "nocodb__listbases": [{ id: "base1", title: "jarvis-memory", description: CANARY }],
  "nocodb__gettableslist": { list: [{ id: "t1" }, { id: "t2" }, { id: "t3" }] },
  "nocodb__queryrecords": { records: [
    { fields: { date: "2026-12-20", section: "system", score: 6.8 } },
    { fields: { date: "2026-12-20", section: "brain", score: 6 } },
    { fields: { date: "2026-12-20", section: "agents_avg", score: 6.8 } },
    { fields: { date: "2026-12-20", section: "jarvis", score: 7 } },
  ] },
  "kaneo_archestra_oauth__list_tasks": { data: { columns: [{ slug: "in-progress", tasks: [
    { id: "t1", number: 188, title: "Задача", status: "in-progress", createdAt: "2026-12-25T10:00:00.000Z", labels: [{ name: "🤖 Jarvis" }] },
  ] }] }, pagination: { total: 1, page: 1, totalPages: 1 } },
  "duckdb_corpus_read__list_tables": { success: true, tables: [{ schema: "main", name: "chunks" }, { schema: "main", name: "docs" }] },
  "omnigraph__graphs": { graphs: [{ graph_id: "agent-work", display_name: "Agent work" }, { graph_id: "engineering", display_name: "Engineering" }] },
  "baalda__list_vaults": [{ vaultId: "vault-1", name: "kokikillara" }],
  "baalda__list_notes": [{ docId: "n1", title: CANARY }, { docId: "n2", title: CANARY }],
  "nod_control__health": { nod: "up", health: { ok: true }, bots: 1, tasks: 0 },
  "nod_control__list_bots": [{ id: "bot1", name: "BOSS", status: "idle", instructions: CANARY }, { id: "bot2", name: "DevOps", status: "needs_you" }],
  "archestra__list_runtime_credentials": { credentials: [{ id: "c1", name: CANARY }, { id: "c2", name: CANARY }] },
};
const gateway = (req: IncomingMessage, body: string): Answer => {
  const call = JSON.parse(body) as { id?: number; method: string; params: { name?: string } };
  if (call.id === undefined) return { status: 202, raw: "" };
  const answer = gatewayTools[call.params.name ?? ""] ?? {};
  const result = call.method === "initialize"
    ? { protocolVersion: "2025-06-18", capabilities: {}, serverInfo: {} }
    : call.params.name?.startsWith("baalda__")
      ? { structuredContent: { results: answer }, content: [{ type: "text", text: JSON.stringify(answer) }] }
      : { content: [{ type: "text", text: JSON.stringify(answer) }] };
  return { body: { jsonrpc: "2.0", id: call.id, result } };
};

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
  rights = { log: ["read"], guardrailsLog: ["read"] };
  routes = {
    "/arch/api/agents": (req) => {
      const query = new URL(req.url!, "http://x").searchParams;
      if (query.get("includeTools") !== "false") return { status: 400 }; // only a count is needed
      const offset = Number(query.get("offset"));
      const all = [...Array.from({ length: 101 }, (_, i) => agent(i + 1, `Агент ${i + 1}`)), agent(200, "Coding gateway", { agentType: "mcp_gateway", scope: "team" }), agent(201, "QM", { agentType: "mcp_gateway", scope: "org", slug: "qm" }), agent(202, "live-os-collector-2", { agentType: "mcp_gateway", scope: "org", slug: "live-os-collector-2" })];
      return { body: { data: all.slice(offset, offset + 100), pagination: { hasNext: offset + 100 < all.length } } };
    },
    "/arch/api/internal_mcp_catalog": () => ({ body: [catalog(1, "GitHub"), catalog(2, "hindsight-mcp"), catalog(3, "Gmail"), catalog(4, "Never installed"), catalog(5, "Built in", { serverType: "builtin" }), catalog(6, "Half")] }),
    "/arch/api/mcp_server": () => ({ body: [
      install(1), install(2), install(3, { oauthRefreshError: "refresh_failed", oauthRefreshErrorMessage: CANARY }),
      install(6), install(6, { localInstallationStatus: "error" }),
    ] }),
    "/arch/api/skills": (req) => {
      const offset = Number(new URL(req.url!, "http://x").searchParams.get("offset"));
      const all = Array.from({ length: 105 }, (_, i) => skill(i + 1));
      return { body: { data: all.slice(offset, offset + 100), pagination: { hasNext: offset + 100 < all.length, total: all.length } } };
    },
    // What the collector's role gets today.
    ...Object.fromEntries(["mcp-tool-calls", "openappa/guardrail-events", "limits", "statistics/overview"].map((path) => [`/arch/api/${path}`, () => ({ status: 403, body: { error: { message: CANARY } } })])),
    "/arch/api/user/permissions": () => ({ body: rights }),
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
    "/arch/v1/mcp/live-os-collector-2": gateway,
    "/cool/api/v1/servers": () => ({ body: [{ uuid: "srv1", name: "localhost", is_reachable: true, is_usable: true, user: CANARY }] }),
    "/cool/api/v1/applications": () => ({ body: [] }),
    "/cool/api/v1/services": () => ({ body: [] }),
    "/cool/api/v1/databases": () => ({ body: [] }),
    "/cool/api/v1/projects": () => ({ body: [{ uuid: "proj1", name: "kokimoto-server" }] }),
    "/cool/api/v1/projects/proj1/environments": () => ({ body: [
      { id: 1, uuid: "env-prod", name: "production" }, { id: 2, uuid: "env-arch", name: "archive" }] }),
    "/cool/api/v1/vulnerabilities": () => ({ body: { resources: [
      { uuid: "a1b2c3d4", name: "Live OS", security: { status: "ok", problem_count: 0, exploited_count: 0 } },
      { uuid: "b1b2c3d4", name: "Kaneo", security: { status: "no_fix", problem_count: 9, exploited_count: 5 } },
      { uuid: "c1b2c3d4", name: "Postgres", security: { status: "check_needed", problem_count: 0, exploited_count: 0 } },
    ] } }),
    "/prox/api2/json/cluster/resources": () => ({ body: { data: [
      { type: "node", node: "amd", status: "online" },
      { type: "node", node: "lenovoto", status: "online" },
      { type: "lxc", node: "amd", vmid: 129, name: "ops-scripts", status: "running" },
      { type: "lxc", node: "amd", vmid: 118, name: "factory", status: "stopped" },
      { type: "lxc", node: "lenovoto", vmid: 123, name: "trueforge", status: "running" },
      { type: "lxc", node: "lenovoto", vmid: 900, name: "base", status: "stopped", template: 1 },
      { type: "qemu", node: "lenovoto", vmid: 200, name: "windows", status: "running", template: 0 },
    ] } }),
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
  PROXMOX_URL: `${base}/prox`, PROXMOX_KEY: "key-prox",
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
    expect(c.documents!.status + c.documents!.feed).not.toMatch(/LEAK-CANARY|key-(arch|router|cool|notify|prox)/);

    const view = snapshot.view().nodes;
    const kinds = (parent: string, kind: string) => view.filter((n) => n.parentId === parent && n.kind === kind).length;
    expect(kinds("archestra", "agent")).toBe(101); // both pages
    expect(find(c, `archestra/agent/${uuid(1)}`)?.toolsCount).toBe(6);
    expect(c.documents!.status).not.toContain("toolNames");
    expect(kinds("archestra", "service")).toBe(1); // only the collector's own gateway stays inside
    // A new bot gateway stands on the map by itself, with a line to Archestra. No manual list.
    expect(find(c, "client/qm")).toMatchObject({ label: "QM", kind: "client", state: "ok" });
    expect(find(c, "client/qm")?.parentId).toBeUndefined();
    expect(status(c).links).toContainEqual({ from: "archestra", to: "client/qm", active: false });
    expect(kinds("archestra", "mcp")).toBe(5); // not the one never installed
    expect(view.filter((n) => n.parentId === "ninerouter").map((n) => n.label).sort()).toEqual(["Free", "Workers", "glm", "ocg"]);
    expect(kinds("trueforge", "agent")).toBe(2);
    for (const id of ["archestra", "ninerouter", "trueforge", "ops-scripts", "brain", "register", "corpus", "omnigraph", "baalda", "nod", "openmausbot", "proxmox", "vault"]) {
      expect(stateOf(view.find((n) => n.id === id)!, Date.now()), id).toBe("ok");
    }
    // Coolify is red only for the security alert, not for the stopped app.
    expect(stateOf(view.find((n) => n.id === "coolify")!, Date.now())).toBe("blocked");
    expect(find(c, "brain")).toMatchObject({ stats: [{ label: "Документи", value: "468" }, { label: "Тагове", value: "12" }] });
    expect(find(c, "register")).toMatchObject({ stats: [{ label: "Бази", value: "1" }, { label: "Таблици", value: "3" }] });
    expect(find(c, "proxmox")).toMatchObject({ stats: [
      { label: "Машини", value: "2" }, { label: "Контейнери работят", value: "2" }, { label: "Контейнери спрени", value: "1" },
      { label: "Виртуални машини работят", value: "1" }, { label: "Виртуални машини спрени", value: "0" }, { label: "Шаблони", value: "1" },
    ] });
    // The pillar works. The one bot that waits for him is the problem, and it says so by name.
    expect(find(c, "openmausbot")).toMatchObject({ state: "ok", stats: [{ label: "Ботове", value: "2" }, { label: "Чакат теб", value: "1" }] });
    expect(find(c, "openmausbot/bot/bot1")).toMatchObject({ label: "BOSS", state: "ok" });
    expect(find(c, "openmausbot/bot/bot2")).toMatchObject({ label: "DevOps", state: "blocked", blockedReason: expect.stringContaining("Чака теб: задал е въпрос") });
    expect(find(c, "proxmox/host/amd")).toMatchObject({ stats: [{ label: "Контейнери работят", value: "1" }, { label: "Контейнери спрени", value: "1" }] });
    expect(find(c, "proxmox/host/lenovoto")).toMatchObject({ state: "ok", stats: expect.arrayContaining([{ label: "Контейнери работят", value: "1" }, { label: "Контейнери спрени", value: "0" }]) });
    expect(find(c, "vault")).toMatchObject({ stats: [{ label: "Ключове в сейфа", value: "2" }] });
  });

  it("collects storage details in the regular cycle, without copying names into map, feed, history or state", async () => {
    const path = "/arch/v1/mcp/live-os-collector-2";
    routes[path] = (req, body) => {
      const { id, method, params } = JSON.parse(body);
      const result = (r: object) => ({ body: { jsonrpc: "2.0", id, result: r } });
      // Regression (#274): the Brain/Corpus catalogue tools are advertised only on page two.
      // A first-page-only scan must not mark them unlisted / partial.
      if (method === "tools/list") return params.cursor === "page-2"
        ? result({ tools: [{ name: "hindsight__list_banks" }, { name: "duckdb_corpus_read__list_collections" }] })
        : result({ tools: [{ name: "hindsight__list_documents" }], nextCursor: "page-2" });
      if (params.name === "baalda__list_folders") return result({ structuredContent: { results: [
        { folderId: "f1", name: "Ops", path: "Ops", parentId: null },
      ] } });
      if (params.name === "baalda__list_notes") {
        const next = params.arguments.cursor === "next";
        return result({ structuredContent: { results: [{ relPath: `Ops/${next ? "Second" : "First"}.md`, body: CANARY }], nextCursor: next ? null : "next" } });
      }
      if (params.name === "hindsight__list_banks") return result({ structuredContent: { banks: [{ name: "Project bank", mission: CANARY }] } });
      if (params.name === "duckdb_corpus_read__list_collections") return result({ structuredContent: { collections: [{ name: "Books", content: CANARY }] } });
      if (params.name === "archestra__list_runtime_credentials") return result({ structuredContent: { credentials: [{ name: "Sample definition", kind: "api_key", value: CANARY }] } });
      return gateway(req, body);
    };
    const dir = mkdtempSync(join(tmpdir(), "collector-storage-"));
    const { c, log } = start({ STATE_DIRECTORY: dir });
    await c.cycle();
    const keeper = new SnapshotKeeper();
    keeper.ingest(status(c), T0);
    expect(keeper.storage.baalda?.groups[0]).toMatchObject({ count: 2, items: [{ name: "Ops", count: 2, countUnit: "notes" }] });
    expect(c.documents!.status).not.toMatch(/First\.md|Second\.md|"name":"(First|Second)"|docId|relPath/);
    expect(keeper.storage.brain?.groups[0]?.items[0]?.name).toBe("Project bank");
    expect(keeper.storage.corpus?.groups[0]?.items[0]?.name).toBe("Books");
    expect(seen.filter((r) => r.path === path && r.body.includes('"tools/list"')).map((r) => JSON.parse(r.body).params.cursor)).toContain("page-2");
    expect(keeper.storage.vault?.groups[0]?.items).toEqual([{ name: "Sample definition", category: "api_key" }]);
    expect(c.documents!.status).not.toContain(CANARY);
    expect(JSON.stringify(keeper.view()) + c.documents!.feed + readFileSync(join(dir, "state.json"), "utf8") + log.join(" "))
      .not.toMatch(/Sample definition|Project bank|Second|LEAK-CANARY/);
    routes[path] = () => ({ status: 403 }); later(1); await c.cycle();
    keeper.ingest(status(c), Date.now());
    expect(keeper.storage.baalda).toMatchObject({ gap: "denied", groups: [] });
  });

  describe("Brain and Corpus optional catalogues", () => {
    const path = "/arch/v1/mcp/live-os-collector-2";
    const primary = ["hindsight__list_documents", "hindsight__list_tags", "duckdb_corpus_read__list_tables"];
    const optional = ["hindsight__list_banks", "duckdb_corpus_read__list_collections"];
    const failures = ["advertised calls denied", "tools/list denied", "cursor beyond four pages", "malformed list", "primary reads failed"] as const;
    const collect = async (scenario: "absent" | typeof failures[number]) => {
      routes[path] = (req, body) => {
        const { id, method, params } = JSON.parse(body);
        const result = (r: object) => ({ body: { jsonrpc: "2.0", id, result: r } });
        if (method === "tools/list") {
          const tools = (scenario === "advertised calls denied" ? [...primary, ...optional] : primary).map(name => ({ name }));
          if (scenario === "tools/list denied") return { status: 403 };
          if (scenario === "cursor beyond four pages") return result({ tools, nextCursor: String(Number(params.cursor ?? 0) + 1) });
          if (scenario === "malformed list") return result({ tools: [...tools, {}] });
          return result({ tools });
        }
        if (scenario === "advertised calls denied" && optional.includes(params.name)) return { status: 403 };
        if (scenario === "primary reads failed") {
          if (params.name === primary[0]) return result({ structuredContent: { error: CANARY } });
          if (params.name === primary[2]) return result({ structuredContent: { success: false, tables: [] } });
        }
        return gateway(req, body);
      };
      const { c } = start();
      await c.cycle();
      const keeper = new SnapshotKeeper();
      expect(keeper.ingest(status(c), T0)).toBe(true);
      const health = { state: "ok" as const, generatedAt: keeper.generatedAt, rejected: keeper.rejected };
      const called = seen.filter(r => r.path === path).map(r => JSON.parse(r.body).params.name as string | undefined);
      return { storage: keeper.storage, called, view: (root: string) => storageView(keeper.storage, root, "live", health, T0) };
    };

    it("does not warn for unadvertised catalogues when the primary reads work, and reports no count or names", async () => {
      const { storage, called, view } = await collect("absent");
      expect(called).toEqual(expect.arrayContaining(primary));
      expect(called.filter(name => name && optional.includes(name))).toEqual([]);
      for (const root of ["brain", "corpus"] as const) {
        expect(storage[root]?.gap).toBeUndefined();
        expect(storage[root]?.groups[0]).toMatchObject({ count: null, items: [] });
        expect(storage[root]?.groups[0]?.gap).toBeUndefined();
        const panel = view(root);
        expect(panel.summary).toMatchObject({ status: "ok", count: null, reason: "Източникът не подава брой." });
        expect(catalogueNote(root, panel, T0)).toBeUndefined();
      }
      expect(view("corpus").groups[1]).toMatchObject({ name: "Таблици", count: 2 });
    });

    it.each(failures)("keeps catalogue warnings: %s", async scenario => {
      const { storage, called, view } = await collect(scenario);
      if (scenario === "advertised calls denied") expect(called).toEqual(expect.arrayContaining(optional));
      expect(storage.brain?.gap).toBe("banks");
      expect(storage.corpus?.groups[0]?.gap).toBe("collections");
      expect(view("brain").summary).toMatchObject({ status: "unreadable", count: null });
      expect(view("corpus").summary).toMatchObject({ status: scenario === "primary reads failed" ? "unreadable" : "partial", count: null });
    });
  });

  it("only reads: GET everywhere, named read tools at Notify and the pillar gateway", async () => {
    const { c } = start();
    await c.cycle();
    const posts = seen.filter((r) => r.method === "POST").map((r) => r.path);
    expect(new Set(posts)).toEqual(new Set(["/notify/mcp", "/arch/v1/mcp/live-os-collector-2"]));
    const gatewayCalls = seen.filter((r) => r.path === "/arch/v1/mcp/live-os-collector-2")
      .map((r) => (JSON.parse(r.body) as { params: { name?: string } }).params.name).filter(Boolean);
    expect(gatewayCalls).toEqual(expect.arrayContaining(["hindsight__list_documents", "nocodb__listworkspaces", "baalda__list_notes"]));
    expect(gatewayCalls.every((name) => /list|graphs|health|queryrecords/.test(name!))).toBe(true);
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
    expect(status(c).links).toContainEqual({ from: "archestra", to: "brain", active: false });
  });

  it("Coolify: a stopped app is a statistic, red is only for security alerts, a planned stop is left out", async () => {
    const { c } = start();
    await c.cycle();
    expect(find(c, "coolify/app/b1b2c3d4")).toMatchObject({ state: "stopped" });
    expect(find(c, "coolify")).toMatchObject({
      state: "blocked",
      blockedReason: expect.stringContaining("1 от 3"),
      stats: [
        { label: "Машини", value: "1" },
        { label: "Работещи ресурси", value: "2 от 4" },
        { label: "От работещите · с проблем в проверката", value: "1 от 2" },
        { label: "Спрени ресурси", value: "1 от 4" },
        { label: "Без потвърден статус", value: "1 от 4" },
        { label: "Сигурност · записи с проблем", value: "1 от 3" },
        { label: "От тях без поправка", value: "1 от 1" },
        { label: "Записи за проверка", value: "1 от 3" },
        { label: "Експлоатирани уязвимости · сбор по записи", value: "5" },
      ],
    });
    // Without security alerts the same stopped app does not make Coolify red.
    routes["/cool/api/v1/vulnerabilities"] = () => ({ body: { resources: [
      { uuid: "b1b2c3d4", name: "Kaneo", security: { status: "ok", problem_count: 0, exploited_count: 0 } },
    ] } });
    const calm = start().c;
    await calm.cycle();
    expect(find(calm, "coolify")).toMatchObject({ state: "ok" });
    expect(find(calm, "coolify/app/b1b2c3d4")).toMatchObject({ state: "stopped" });
    expect(find(c, "coolify/app/c1b2c3d4")).toMatchObject({ state: "ok", issues: 1, kind: "store" });
    expect(find(c, "coolify/app/d1b2c3d4")).toBeUndefined();
    const quiet = start({ COLLECTOR_QUIET: "coolify/app/b1b2c3d4" }).c;
    await quiet.cycle();
    expect(find(quiet, "coolify/app/b1b2c3d4")).toBeUndefined();
  });

  it("Coolify: archived resources are gone from Live OS entirely, problems included", async () => {
    routes["/cool/api/v1/applications"] = () => ({ body: [
      { uuid: "a1b2c3d4", name: "Live OS", environment_id: 1 },
      { uuid: "b1b2c3d4", name: "Kaneo", environment_id: 2 },
    ] });
    routes["/cool/api/v1/services"] = () => ({ body: [] });
    routes["/cool/api/v1/databases"] = () => ({ body: [] });
    const { c } = start();
    await c.cycle();
    // The archived app has no row, is in no count, and its no_fix security record is gone too.
    expect(find(c, "coolify/app/b1b2c3d4")).toBeUndefined();
    expect(find(c, "coolify")).toMatchObject({ state: "ok" });
    expect(JSON.stringify(status(c))).not.toContain("b1b2c3d4");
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
    expect(status(c).links).toContainEqual({ from: "archestra", to: "brain", active: true });
    later(2);
    await c.cycle();
    expect(status(c).nodes.some((n) => n.active)).toBe(false);
  });
});

describe("collector: skills, the log, limits and usage", () => {
  type Extra = { sights: Record<string, unknown>[]; events: Record<string, unknown>[] };
  const doc = (c: Collector) => JSON.parse(c.documents!.status) as Extra;
  const sight = (c: Collector, id: string) => doc(c).sights.find((s) => s.id === id);
  const call = (n: number, extra: object = {}) => ({ id: uuid(5000 + n), agentId: uuid(2), mcpServerName: "GitHub", method: "tools/call", createdAt: ago(n), userName: "Kostadin",
    toolCall: { id: "t", name: "github__get_file", arguments: { token: CANARY } }, toolResult: { isError: false, content: CANARY }, ...extra });
  const open = () => {
    const consult = (n: number, extra: object) => ({ type: "consult", agent: { id: uuid(1), name: "Агент 1" }, consult: {
      id: uuid(4000 + n), agentId: uuid(1), createdAt: ago(n), externalName: "delete-guard", outcome: "answered", request: CANARY, rawResponse: CANARY, diagnostics: CANARY, ...extra,
    } });
    routes["/arch/api/openappa/guardrail-events"] = () => ({ body: { data: [
      consult(1, { answer: { verdict: "deny", note: CANARY } }), consult(2, { answer: { verdict: "ok" } }), consult(3, { answer: { other: 1 } }), consult(4, { outcome: "timeout", answer: null }),
      { type: "yell", yell: { id: uuid(4100), agentId: null, agent: { name: "Researcher" }, message: "Нямам достъп.", createdAt: ago(5), resolvedAt: null, caller: { email: CANARY } } },
      consult(6, { answer: { delta: { trust: "trusted", audience: null }, emits: [], forwards: [CANARY], requires: [] } }),
      consult(7, { answer: { delta: { trust: "suspicious", audience: "internal" } } }),
      consult(8, { answer: { delta: { trust: null, audience: null } } }),
      consult(9, { answer: { requires: [CANARY] } }),
      consult(10, { answer: { delta: { audience: [CANARY] } } }),
      consult(11, { answer: { decision: "deny", delta: { trust: "trusted" } } }),
      { type: "yell", yell: { id: uuid(4101), createdAt: ago(12), resolvedAt: ago(1) } },
    ], pagination: { hasNext: false } } });
    routes["/arch/api/mcp-tool-calls"] = () => ({ body: { data: [
      call(1), call(2, { toolResult: { isError: true, content: CANARY } }), call(3, { agentId: uuid(201), toolCall: { __redacted: "log_content_policy" } }), call(4, { method: "tools/list" }),
    ], pagination: { hasNext: false } } });
    routes["/arch/api/limits"] = () => ({ body: [{ limitValue: 10, throughputUsage: { currentUsage: 10 } }, { limitValue: 5, modelUsage: [{ cost: 1 }, { cost: 2 }] }] });
    routes["/arch/api/statistics/overview"] = () => ({ body: { totalRequests: 12, totalTokens: 3400, totalCost: 1.239, topAgent: CANARY } });
  };

  it("every skill the key may see is a row, over all pages, and one that is gone is not sent again", async () => {
    const { c } = start();
    await c.cycle();
    const rows = status(c).nodes.filter((n) => n.kind === "skill");
    expect(rows).toHaveLength(105);
    expect(rows[0]).toMatchObject({ parentId: "archestra", label: "skill-1", state: "ok", about: "Описание", scope: "org" });
    expect(sight(c, "skills")).toMatchObject({ state: "ok" });
    expect(c.documents!.status).not.toContain(CANARY);
    routes["/arch/api/skills"] = () => ({ body: { data: [skill(1, { lastSyncError: CANARY })], pagination: { hasNext: false } } });
    later(1);
    await c.cycle();
    expect(status(c).nodes.filter((n) => n.kind === "skill")).toMatchObject([{ issues: 1, about: expect.stringContaining("не мина") }]);
  });

  it("gives each agent its own numbers, and none at all when Archestra answers for the asking account only", async () => {
    const { c } = start();
    open();
    const usage = (requests: number) => () => ({ body: { totals: { requests }, data: [
      { agentId: uuid(1), agentName: CANARY, requests, failedRequests: 2, toolCalls: 7, sessions: 3, totalTokens: 9, billedCost: 0.5, subscriptionCost: 0 },
      { agentId: null, agentName: CANARY, requests: 1, failedRequests: 0, toolCalls: 0, sessions: 1, totalTokens: 1, billedCost: 0, subscriptionCost: 0 },
    ] } });
    routes["/arch/api/statistics/agent-usage"] = usage(12);
    await c.cycle();
    const values = (n: number) => (find(c, `archestra/agent/${uuid(n)}`) as { stats?: { value: string }[] }).stats?.map((s) => s.value);
    expect(values(1)).toEqual(["3", "12", "2", "7", "$0.50"]);
    expect(values(2)).toEqual(Array(5).fill("Не се чете")); // An omitted agent is not a measured zero.
    expect(c.documents!.status).not.toContain(CANARY);
    routes["/arch/api/statistics/agent-usage"] = usage(4); // the factory made 12
    later(1); await c.cycle();
    expect(values(1)).toBeUndefined();
    expect(JSON.stringify(sight(c, "usage")?.facts)).toContain("member:read");
  });

  it("a refused permission is said on the map, without an alarm, a failed run or a number", async () => {
    const { c } = start();
    for (let m = 0; m < 5; m++) { later(m); await c.cycle(); }
    for (const id of ["actions", "guardrails", "limits", "usage"]) expect(sight(c, id), id).toEqual({ id, state: "denied" });
    expect(doc(c).events).toEqual([]);
    expect(c.problems).toEqual([]);
    expect(feed(c).items.filter((i) => String(i.id).startsWith("collector/"))).toEqual([]);
    expect(find(c, "archestra")).toMatchObject({ state: "ok" });
  });

  it("keeps both event streams on a permissions 404 and never guesses their scope", async () => {
    open();
    const { c, log } = start();
    const permissions = "/arch/api/user/permissions";
    routes[permissions] = () => ({ status: 404, body: { message: CANARY } });
    await c.cycle();
    for (const id of ["actions", "guardrails"]) {
      expect(sight(c, id)).toMatchObject({ state: "ok", scope: "unknown", readAt: ago(0) });
    }
    expect(seen.filter((r) => r.path === permissions)).toHaveLength(1);
    const site = new SnapshotKeeper();
    site.ingest(status(c), Date.now());
    expect(site.activity.rejected).toBe(0);
    expect(site.activity.events).toHaveLength(15);
    expect(site.activity.sights?.find((s) => s.id === "guardrails")).toMatchObject({ scope: "unknown" });
    expect(c.documents!.status + log.join(" ")).not.toContain(CANARY);

    // A real denial wins. Other resources and the last good read retain their own times.
    routes["/arch/api/mcp-tool-calls"] = () => ({ status: 403 });
    routes[permissions] = () => ({ body: { log: ["read", "admin"] } });
    later(1);
    await c.cycle();
    expect(sight(c, "actions")).toEqual({ id: "actions", state: "denied", readAt: ago(0), facts: [{ label: "Различни агенти", value: "2" }] });
    expect(sight(c, "guardrails")).toMatchObject({ state: "ok", scope: "unknown", readAt: ago(-1) });
  });

  it("reads the scope from its own role when Archestra cannot tell its permissions, and only from a shape it knows", async () => {
    open();
    const [permissions, path] = ["/arch/api/user/permissions", "/arch/api/roles/r0Le"];
    routes[permissions] = () => ({ status: 404 });
    const role = (permission: unknown, extra: object = {}) => ({ body: { id: "r0Le", role: "live_os_collector", name: CANARY, predefined: false, permission, ...extra } });
    const scopes = async (answer: Answer | null, extra: Record<string, string> = { ARCHESTRA_COLLECTOR_ROLE: "r0Le" }) => {
      if (answer) routes[path] = () => answer; else delete routes[path];
      seen = [];
      const { c } = start(extra);
      await c.cycle();
      expect(c.documents!.status).not.toContain(CANARY);
      return [sight(c, "actions")?.scope, sight(c, "guardrails")?.scope];
    };
    const all = { ac: ["read"], log: ["read", "read-metadata", "admin"], guardrailsLog: ["read", "admin"] };
    expect(await scopes(role(all))).toEqual(["admin", "admin"]);
    expect(seen.filter((r) => r.path === path)).toHaveLength(1);
    expect(await scopes(role({ ...all, guardrailsLog: ["read"] }))).toEqual(["admin", "own"]);
    expect(await scopes(role({ ac: ["read"], log: ["read"], guardrailsLog: ["read"] }))).toEqual(["own", "own"]);

    const unknown = ["unknown", "unknown"];
    expect(await scopes({ status: 403 })).toEqual(unknown);
    expect(await scopes(null)).toEqual(unknown); // 404: the name was given instead of the id
    expect(await scopes({ raw: "<html>" })).toEqual(unknown);
    expect(await scopes(role(JSON.stringify(all)))).toEqual(unknown);
    expect(await scopes(role({ ac: ["read"], log: "admin", guardrailsLog: [1, "admin"] }))).toEqual(unknown);
    expect(await scopes(role(undefined, { permissions: all }))).toEqual(unknown);
    expect(await scopes(role(all, { id: "other" }))).toEqual(unknown);
    expect(await scopes(role(all, { role: "admin" }))).toEqual(unknown); // another role proves nothing about our key
    // The id of another role was copied, whatever that one is called on the screen.
    expect(await scopes(role(all, { role: "auditors", name: "live-os-collector" }))).toEqual(unknown);
    expect(await scopes(role(all, { role: "auditors" }), { ARCHESTRA_COLLECTOR_ROLE: "r0Le", ARCHESTRA_COLLECTOR_ROLE_NAME: "Auditors" })).toEqual(["admin", "admin"]);
    // Our key has just read it, so a role that may not read roles is not ours.
    expect(await scopes(role({ ...all, ac: [] }))).toEqual(unknown);

    // With its account the key proves the role itself, and then the word of the operator is never enough.
    const key = `archestra_${"k".repeat(43)}`, self = { ARCHESTRA_KEY: key, ARCHESTRA_COLLECTOR_ROLE: "r0Le", ARCHESTRA_COLLECTOR_ACCOUNT: uuid(77) };
    const proof = `/arch/api/service-accounts/${uuid(77)}`;
    const account = (extra: object = {}) => () => ({ body: { id: uuid(77), name: CANARY, role: "live_os_collector", disabled: false, tokens: [{ tokenStart: "archestra_zzzzzz", disabled: false }, { tokenStart: key.slice(0, 16), disabled: false }], ...extra } });
    routes[proof] = account();
    expect(await scopes(role(all), self)).toEqual(["admin", "admin"]);
    for (const [name, answer] of Object.entries({
      "another role": account({ role: "member" }), "several roles": account({ role: "live_os_collector,member" }), "stopped": account({ disabled: true }),
      "another key": account({ tokens: [{ tokenStart: "archestra_zzzzzz", disabled: false }] }), "a stopped key": account({ tokens: [{ tokenStart: key.slice(0, 16), disabled: true }] }),
      "no keys": account({ tokens: undefined }), "refused": () => ({ status: 403 }), "not there": () => ({ status: 404 }),
    })) {
      routes[proof] = answer;
      expect(await scopes(role(all), self), name).toEqual(unknown);
    }

    // Not set: nothing more is asked. An answer about ourselves always wins.
    expect(await scopes(role(all), {})).toEqual(unknown);
    expect(seen.some((r) => r.path.startsWith("/arch/api/roles"))).toBe(false);
    const sources = "/arch/api/user/permission-sources";
    routes[sources] = () => ({ body: [{ role: "member", team: null, permissions: { log: ["read"] } }] });
    expect(await scopes(role(all))).toEqual(["own", "unknown"]);
    routes[sources] = () => ({ body: [{ role: "", permissions: all }] });
    expect(await scopes(role(all))).toEqual(unknown);
    expect(seen.some((r) => r.path === path)).toBe(false);
    routes[sources] = () => ({ body: [] });
    expect(await scopes(role(all))).toEqual(["admin", "admin"]);
    routes[permissions] = () => ({ status: 403 });
    expect(await scopes(role(all))).toEqual(unknown);
    routes[permissions] = () => ({ body: { log: ["read"] } });
    expect(await scopes(role(all))).toEqual(["own", "unknown"]);
    expect(seen.some((r) => r.path === path)).toBe(false);
    expect(() => start({ ARCHESTRA_COLLECTOR_ROLE: "../users" })).toThrow("ARCHESTRA_COLLECTOR_ROLE");
    expect(() => start({ ...self, ARCHESTRA_COLLECTOR_ACCOUNT: "me" })).toThrow("ARCHESTRA_COLLECTOR_ACCOUNT");
  });

  it("requires current per-log grants; a service account's visible agents prove activity, not admin", async () => {
    open();
    const { c, log } = start();
    routes["/arch/api/user/permissions"] = () => ({ status: 404 });
    const sources = "/arch/api/user/permission-sources";
    routes[sources] = () => ({ body: [] });
    routes["/arch/api/openappa/guardrail-events"] = () => ({ body: { data: [1, 2, 2].map((agentId, i) => ({
      type: "yell", yell: { id: uuid(4300 + i), agentId: uuid(agentId), createdAt: ago(i), resolvedAt: null },
    })) } });
    await c.cycle();
    for (const id of ["actions", "guardrails"]) expect(sight(c, id)).toMatchObject({
      state: "ok", scope: "unknown", facts: [{ label: "Различни агенти", value: "2" }],
    });
    expect(seen.filter((r) => r.path === sources).map((r) => r.method)).toEqual(["GET"]);

    // Explicit grants, not the role's name. A removed grant or empty answer cannot inherit the previous scope.
    routes[sources] = () => ({ body: [{ role: CANARY, team: null, permissions: { log: ["read", "admin"], guardrailsLog: ["read"] } }] });
    later(1); await c.cycle();
    expect(sight(c, "actions")?.scope).toBe("admin");
    expect(sight(c, "guardrails")?.scope).toBe("own");
    expect(c.documents!.status + log.join(" ")).not.toContain(CANARY);
    routes[sources] = () => ({ body: [{ role: "admin", team: null, permissions: { log: ["admin"], guardrailsLog: ["read", "admin", 1] } }] });
    routes["/arch/api/openappa/guardrail-events"] = () => ({ body: { data: [] } });
    later(2); await c.cycle();
    expect(sight(c, "actions")?.scope).toBe("unknown");
    expect(sight(c, "guardrails")?.scope).toBe("unknown");
    expect(sight(c, "guardrails")?.facts).toBeUndefined(); // retained yells are not current evidence
    expect(doc(c).events.some((e) => e.from === "guardrails")).toBe(true);

    routes["/arch/api/user/permissions"] = () => ({ status: 403 });
    routes[sources] = () => ({ body: [{ role: "old", permissions: { log: ["read", "admin"] } }] });
    later(3); await c.cycle();
    expect(sight(c, "actions")?.scope).toBe("unknown");
    expect(seen.filter((r) => r.path === sources)).toHaveLength(3);
  });

  it("lights up by itself when the role gets the rights, with names from the list of agents and no content of a call", async () => {
    const { c } = start();
    await c.cycle();
    open();
    rights = { log: ["read", "admin"], guardrailsLog: ["read", "admin"] };
    later(1);
    await c.cycle();
    for (const id of ["actions", "guardrails", "limits", "usage"]) expect(sight(c, id), id).toMatchObject({ state: "ok" });
    for (const id of ["actions", "guardrails"]) expect(sight(c, id)?.scope).toBe("admin");
    const call = { who: "Агент 2", what: "Ползва get_file от GitHub", nodeId: `archestra/agent/${uuid(2)}` };
    const check = { who: "Агент 1", what: "Проверка от delete-guard", nodeId: `archestra/agent/${uuid(1)}` };
    const logged = doc(c).events;
    expect(logged).toMatchObject([
      { ...call, result: "allowed" },
      { ...check, result: "blocked" },
      { ...call, result: "failed" },
      { ...check, result: "allowed" },
      { who: "QM", what: "Ползва инструмент от GitHub", result: "allowed", nodeId: "client/qm" },
      { ...check, result: "unclear" },
      { ...check, result: "suspicious", why: expect.stringContaining("изтече") },
      { who: "Researcher", what: "Каза, че правилата му пречат да си свърши работата", result: "suspicious" },
      { ...check, result: "allowed", why: expect.stringContaining("повишено") },
      { ...check, result: "allowed", why: expect.stringMatching(/понижено.*подозрителни.*вътрешно/) },
      { ...check, result: "allowed", why: expect.stringContaining("Без промяна") },
      { ...check, result: "allowed", why: expect.stringContaining("Без промяна") },
      { ...check, result: "allowed", why: expect.stringContaining("получатели") },
      { ...check, result: "blocked" },
      { id: `yell/${uuid(4101)}`, result: "allowed" },
    ]);
    expect(logged.find((e) => e.who === "Researcher")).not.toHaveProperty("nodeId");
    expect(sight(c, "limits")?.facts).toEqual([{ label: "Лимити", value: "2" }, { label: "Достигнати лимити", value: "1" }]);
    expect(sight(c, "usage")?.facts).toEqual([{ label: "Разход по агент", value: "Не се чете. Трябва member:read" }, { label: "Заявки за 24 часа", value: "12" }, { label: "Токени за 24 часа", value: "3400" }, { label: "Разход за 24 часа", value: "$1.24" }]);
    expect(c.documents!.status).not.toContain(CANARY);
    const site = new SnapshotKeeper();
    site.ingest(status(c), Date.now());
    expect([site.rejected, site.activity.rejected, site.activity.events.length, site.activity.sights?.length]).toEqual([0, 0, 15, 5]);

    // Many ordinary lines later, what was stopped is still there. Ordinary old lines are not.
    routes["/arch/api/openappa/guardrail-events"] = () => ({ body: { data: [], pagination: { hasNext: false } } });
    later(2);
    await c.cycle();
    expect(doc(c).events.filter((e) => e.from === "guardrails").map((e) => e.result)).toEqual(["blocked", "suspicious", "suspicious", "blocked"]);
  });

  it("uses an exact service account match for an unmapped caller without overriding a gateway, user or app", async () => {
    const { c, log } = start();
    const accounts = "/arch/api/service-accounts";
    const anonymous = { agentId: uuid(810), userName: null, appName: null, serviceAccountId: uuid(811) };
    routes[accounts] = () => ({ body: [{ id: uuid(811), name: "ops-scripts", description: CANARY }, { id: uuid(812), name: `https://example.invalid/${CANARY}` }] });
    routes["/arch/api/mcp-tool-calls"] = () => ({ body: { data: [
      call(1, { ...anonymous, toolResult: { isError: true, _meta: { archestraError: { type: "auth_required", message: CANARY } } } }),
      call(2, { ...anonymous, agentId: uuid(201) }), call(3, { ...anonymous, userName: "User" }), call(4, { ...anonymous, userName: " ", appName: "App" }),
      call(5, { ...anonymous, serviceAccountId: uuid(999) }), call(6, { ...anonymous, serviceAccountId: uuid(812) }),
    ] } });
    await c.cycle();
    const logged = doc(c).events;
    // Unresolved caller ids are said in words, never shown and never invented into a name.
    expect(logged.map((e) => e.who)).toEqual(["ops-scripts", "QM", "User", "App", "Служебен акаунт без видимо име", "Служебен акаунт без видимо име"]);
    expect(logged[0]).toMatchObject({ result: "failed", why: "Няма credential за този MCP" });
    expect(logged[0]).not.toHaveProperty("nodeId");
    expect(logged[1]?.nodeId).toBe("client/qm");
    expect(seen.filter((r) => r.path === accounts).map((r) => r.method)).toEqual(["GET"]);
    expect(c.documents!.status + log.join(" ")).not.toContain(CANARY);
    expect(c.documents!.status).not.toContain(uuid(811));

    routes[accounts] = () => ({ status: 403, body: { message: CANARY } });
    later(1); await c.cycle();
    expect(sight(c, "actions")?.state).toBe("own");
    expect(doc(c).events[0]?.who).toBe("Служебен акаунт без видимо име");
    expect(doc(c).events[1]?.who).toBe("QM");
    expect(c.documents!.status + log.join(" ")).not.toContain(CANARY);
  });

  it("only emits fixed reasons for failed calls, never raw error data, arguments or codes", async () => {
    const { c, log } = start();
    const generic = "Инструментът върна грешка. Подробностите са в Archestra.";
    const detail = `https://example.invalid/timeout?x=${CANARY}`;
    const results = [
      { isError: true, structuredContent: { archestraError: { type: "auth_required", installUrl: detail } } },
      { isError: true, error: `Credential not found for ${CANARY}` },
      { isError: true, content: [{ type: "text", text: `Tool call timeout: ${detail}` }] },
      { error: { code: "timeout", message: detail } },
      { isError: true, _meta: { archestraError: { type: "auth_expired", message: detail } } },
      { error: { type: "assigned_credential_unavailable", message: detail } },
      { isError: true, error: "MCP error -32001: Request timed out" },
      { isError: true, content: [{ type: "text", text: `Validation error: unrecognized key "search" ${detail}` }] },
      { error: { type: "validation", message: detail } },
      { isError: true, error: { code: "not_found", message: detail } },
      { isError: true, content: [{ type: "text", text: `Task not found: ${detail}` }] },
      { isError: true, structuredContent: { error: "not_found", description: detail } },
      // Real Kaneo shape seen live 2026-12-26: JSON text wrapping a path and fixed words.
      { isError: true, content: [{ type: "text", text: `{\n  "error": "/api/task/nonexistent123: Task not found"\n}` }] },
      { isError: true, content: [{ type: "text", text: `{"error":"/api/task/by-ticket-id/195?projectId=${CANARY}: ticketId: Invalid task ticket ID"}` }] },
      { error: { code: 123456, message: `Unexpected ${detail} Task not found` } },
      { isError: true, __redacted: true, error: "auth_required" },
      { isError: false, content: [{ type: "text", text: "Credential not found" }] },
      { __redacted: "log_content_policy" },
    ];
    routes["/arch/api/mcp-tool-calls"] = () => ({ body: { data: results.map((toolResult, i) => call(i, { toolResult })) } });
    await c.cycle();
    const logged = doc(c).events;
    expect(logged.map((e) => e.why)).toEqual([
      "Няма credential за този MCP", "Няма credential за този MCP", "Изтече времето", "Изтече времето",
      "Достъпът до този MCP е изтекъл", "Зададеният credential за този MCP не е достъпен", "Изтече времето",
      "Грешни параметри", "Грешни параметри", "Не е намерено", "Не е намерено", "Не е намерено", "Не е намерено", "Грешни параметри", generic, generic, undefined, undefined,
    ]);
    expect(logged.slice(-2).map((e) => e.result)).toEqual(["allowed", "unclear"]);
    expect(c.documents!.status + log.join(" ")).not.toContain(CANARY);
    expect(seen.some((r) => r.path === "/arch/api/service-accounts")).toBe(false);
  });

  it("\"read\" without \"admin\" shows only the rows of the key itself, and says so", async () => {
    open();
    const { c } = start();
    await c.cycle();
    expect(sight(c, "actions")).toMatchObject({ state: "own", scope: "own" });
    expect(sight(c, "guardrails")).toMatchObject({ state: "own", scope: "own" });
  });
});

describe("collector: what counts as traffic", () => {
  const line = (c: Collector, to: string) => status(c).links.find((l) => l.to === to) as { active: boolean; failed?: boolean } | undefined;
  const hindsight = `archestra/mcp/${uuid(2)}`, github = `archestra/mcp/${uuid(1)}`;
  const used = (n: number, seconds: number) => { routes["/arch/api/mcp_server"] = () => ({ body: [1, 2, 3].map((i) => install(i, i === n ? { lastUsedAt: new Date(T0 + seconds * 1000).toISOString() } : {})) }); };
  const allow = (data: object[]) => {
    rights = { log: ["read", "admin"] };
    routes["/arch/api/mcp-tool-calls"] = () => ({ body: { data, pagination: { hasNext: false } } });
  };
  const call = (n: number, seconds: number, extra: object = {}) => ({ id: uuid(6000 + n), agentId: uuid(2), mcpServerName: "GitHub", method: "tools/call", createdAt: new Date(T0 + seconds * 1000).toISOString(),
    toolCall: { name: "get_file" }, toolResult: { isError: false }, ...extra });

  it("our own reading through Archestra moves nothing, a real use in between does", async () => {
    const { c } = start();
    await c.cycle(); // it calls Hindsight itself, at T0
    used(2, 1);
    later(1);
    await c.cycle();
    expect(find(c, hindsight)).toMatchObject({ active: false });
    expect(line(c, "brain")).toMatchObject({ active: false });
    used(2, 95); // half a minute after our second look
    later(2);
    await c.cycle();
    expect(find(c, hindsight)).toMatchObject({ active: true });
    expect(line(c, "brain")).toMatchObject({ active: true });
    later(3);
    await c.cycle();
    expect(line(c, "brain")).toMatchObject({ active: false });
  });

  it("a server that we do not call is not held back at that moment", async () => {
    const { c } = start();
    await c.cycle();
    used(1, 1);
    later(1);
    await c.cycle();
    expect(find(c, github)).toMatchObject({ active: true });
  });

  it("with the log: each new call moves its server once, an error is marked, our own calls are left out", async () => {
    allow([call(1, -60)]);
    const { c } = start();
    await c.cycle(); // the first look has nothing to compare with
    expect(find(c, github)).toMatchObject({ active: false });
    allow([call(3, 40, { toolResult: { isError: true } }), call(2, 30, { mcpServerName: "hindsight-mcp", agentId: uuid(202) }), call(1, -60)]);
    later(1);
    await c.cycle();
    expect(find(c, github)).toMatchObject({ active: true, failed: true });
    expect(find(c, hindsight)).toMatchObject({ active: false }); // our own gateway
    expect((JSON.parse(c.documents!.status) as { events: { id: string }[] }).events.map((e) => e.id)).toEqual([`call/${uuid(6003)}`, `call/${uuid(6001)}`]);
    later(2);
    await c.cycle();
    expect(find(c, github)).toMatchObject({ active: false });
    expect(find(c, github)?.failed).toBeUndefined();
    routes["/arch/api/mcp-tool-calls"] = () => ({ status: 502 });
    later(3);
    await c.cycle();
    expect(find(c, github)).toMatchObject({ active: false });
  });

  it("joins a coding gateway across pages, keeps both callers and never guesses ownership from sf-", async () => {
    const { c } = start();
    const snapshot = new SnapshotKeeper();
    const gateway = (i: number, slug: string, more: object = {}) => agent(i, slug, { agentType: "mcp_gateway", slug, ...more });
    const rows = [gateway(10, "sf-claude"), gateway(11, "sf-codex", { status: "idle" }), gateway(12, "sf-opencode"),
      gateway(13, "sf-cursor"), gateway(14, "sf-agy"), gateway(15, "sf-unlisted"), gateway(16, "qm"),
      ...Array.from({ length: 93 }, (_, i) => agent(i + 100, `Ordinary ${i}`))];
    routes["/arch/api/agents"] = (req) => {
      const start = Number(new URL(req.url!, base).searchParams.get("offset"));
      return { body: { data: rows.slice(start, start + 100), pagination: { hasNext: start + 100 < rows.length } } };
    };
    allow([call(1, -10, { agentId: uuid(10) }), call(2, -15, { agentId: uuid(20) })]);
    const read = async () => {
      await c.cycle();
      snapshot.ingest(status(c));
      expect(snapshot.rejected).toBe(0);
      expect(c.documents!.status).not.toMatch(/gatewayKey|LEAK-CANARY|codingAgentId/);
      return buildTree(snapshot.view().nodes);
    };
    const initial = await read();
    const id = "factory/codeden";
    expect(initial.children.get(id)?.map((n) => n.codingType)).toEqual(["Claude Code", "Codex", "OpenCode", "Cursor", "agy"]);
    expect(initial.byId.get("client/sf-unlisted")).toMatchObject({ factory: "unassigned", parentId: "factory/unassigned" });
    expect(initial.byId.get("client/qm")).toMatchObject({ parentId: null, kind: "client" });
    expect(codingStatus(initial.byId.get("client/sf-claude")!, T0).working).toBe(true); // real tools/call ten seconds ago
    expect(stateOf(initial.byId.get("client/sf-opencode")!, T0)).toBe("unknown");
    expect(stateOf(initial.byId.get("client/sf-codex")!, T0)).toBe("ok");
    expect(line(c, id)).toMatchObject({ active: false });

    rows.push(agent(20, "Claude A", { gatewayId: uuid(10), status: "error", lastUsedAt: ago(9) }),
      agent(21, "Codex B", { labels: [{ key: "factory", value: "CODE-FACTORY" }], codingType: "Codex", status: "ready" }),
      agent(22, "Runner", { factory: "new factory", codingType: "Rust" }));
    rows[0] = gateway(10, "sf-claude", { lastUsedAt: ago(-0.5) });
    rows[4] = gateway(14, "sf-agy", { factory: "Kokimoto Factory" }); // declaration wins over exact alias
    later(1);
    const tree = await read();
    const real = `archestra/agent/${uuid(20)}`;
    expect(tree.byId.has("client/sf-claude")).toBe(false);
    expect(tree.byId.get(real)).toMatchObject({ parentId: id, factory: "codeden", codingType: "Claude Code", lastUsedAt: ago(-0.5) });
    expect(snapshot.activity.events.filter((e) => e.from === "actions").map((e) => e.nodeId)).toEqual([real, real]);
    expect(snapshot.view().links.filter((l) => l.to === id)).toEqual([{ from: "archestra", to: id, active: true }]);
    expect(tree.children.get("factory/unassigned")).toHaveLength(2);
    expect(tree.byId.get("factory/marshal")?.garageId).toBeUndefined(); // no measured stop
    expect(tree.children.get("factory/marshal")?.map((n) => n.id)).toEqual(["client/sf-agy"]);
    expect(factoryView(tree, tree.byId.get(id)!, Date.now())).toMatchObject({ label: "1 от 5 с грешка", state: "blocked" });
    expect(factoryView(tree, tree.byId.get(id)!, Date.now() + STALE_AFTER_MS + 1)).toMatchObject({ label: "Неизвестно", problems: 0 });
    expect(summarize(snapshot.view().nodes, Date.now()).blocked.filter((n) => n.factory).map((n) => n.id)).toEqual([real]);
  });

  it("50 → 51: two 2D factories and one shared icon, one problem, 12 priority pins and discovery within two minutes including a cached poll", async () => {
    const { c } = start();
    const snapshot = new SnapshotKeeper();
    const poller = new Poller("coding", async () => status(c), snapshot);
    const worker = (i: number) => agent(i, `Worker ${i}`, { factory: i <= 20 ? "marshal" : "codeden", factoryStatus: "running",
      codingType: "Codex", lastSessionAt: i === 49 ? ago(1) : undefined, status: i === 50 ? "error" : i === 49 ? "busy" : "idle" });
    const data = Array.from({ length: 50 }, (_, i) => worker(i + 1));
    routes["/arch/api/agents"] = () => ({ body: { data, pagination: { hasNext: false } } });
    const plan = () => {
      const tree = buildTree(snapshot.view().nodes);
      const ids = tree.top.map((n) => n.id);
      return { tree, positions: [WIDE, NARROW].map((screen) => place(screen, ids, ["dock"]).spots) };
    };
    await c.cycle();
    await poller.refresh();
    const before = plan();
    for (const spots of before.positions) expect([...spots.keys()].filter((id) => id.startsWith("factory/"))).toHaveLength(3);
    const building = factoryView(before.tree, before.tree.byId.get("factory/codeden")!, Date.now())!;
    expect(building).toMatchObject({ problems: 1, total: 30, activeCount: 1 });
    expect(building.members.slice(0, MAX_PEGS).map((m) => m.working ? "active" : m.state)).toEqual(["blocked", "active", ...Array(10).fill("ok")]);
    expect(before.tree.children.get("archestra")?.some((n) => n.factory)).toBe(false);
    const next = `archestra/agent/${uuid(51)}`;
    data.push(worker(51)); // arrived just after the previous look
    vi.setSystemTime(T0 + POLL_MS - 1);
    await poller.refresh(); // another tab has cached the previous document just before publication
    vi.setSystemTime(T0 + POLL_MS);
    await c.cycle();
    await poller.refresh();
    expect(plan().tree.byId.has(next)).toBe(false);
    vi.setSystemTime(T0 + POLL_MS + 30_000);
    await poller.refresh();
    const after = plan();
    expect(after.tree.byId.get(next)?.parentId).toBe("factory/codeden");
    expect(Date.now() - T0).toBeLessThanOrEqual(120_000);
    expect(after.positions).toEqual(before.positions);
  });

  it("preserves joined sf gateway counts even without the global skills list or MCP catalogue, with no invented work or spend", async () => {
    const { c } = start();
    const snapshot = new SnapshotKeeper();
    const id = `archestra/agent/${uuid(21)}`;
    let tools = 31;
    routes["/arch/api/agents"] = (req) => {
      const query = new URL(req.url!, base).searchParams;
      if (query.has("ids")) {
        if (query.get("agentTypes") !== "mcp_gateway") return { status: 400 };
        return { body: { data: [
          { id: uuid(1), toolsCount: tools, tools: tools ? [{ name: CANARY, catalogId: uuid(1) }] : [] },
          { id: uuid(2), toolsCount: 60, tools: [] },
        ] } };
      }
      return { body: { data: [
        agent(1, "sf-claude", { slug: "sf-claude", agentType: "mcp_gateway", toolsCount: tools, lastUsedAt: ago(1) }),
        agent(2, "sf-codex", { slug: "sf-codex", agentType: "mcp_gateway", toolsCount: undefined, machine: "custom-vm" }),
        agent(21, "Claude A", { gatewayId: uuid(1), toolsCount: 60, lastUsedAt: ago(6) }),
      ], pagination: {} } };
    };
    routes["/arch/api/skills"] = () => ({ status: 403 });
    routes["/arch/api/internal_mcp_catalog"] = () => ({ status: 503 });
    routes[`/arch/api/agents/${uuid(1)}/skills`] = () => ({ body: { accessAllSkills: false,
      skills: [{ name: "Review", content: CANARY }, { name: "Test", description: CANARY }] } }); // older response without mcpSkills
    routes[`/arch/api/agents/${uuid(2)}/skills`] = () => ({ body: { skillIds: [uuid(91), uuid(92)] } });
    routes["/arch/api/statistics/overview"] = () => ({ body: { totalRequests: 7, totalTokens: 707, totalCost: 71 } });
    routes["/arch/api/statistics/agent-usage"] = () => ({ body: { totals: { requests: 7 }, data: [
      { kind: "client", agentId: null, clientId: uuid(1), agentName: "sf-claude", billedCost: 71, totalTokens: 707 },
    ] } });
    allow([call(1, -550, { agentId: uuid(1), toolResult: { isError: true } }), call(2, -420, { agentId: uuid(21) }),
      call(3, -400, { agentId: uuid(1), mcpServerName: null, toolResult: { __redacted: true } }),
      call(3, -400, { agentId: uuid(1) }), call(4, -2, { agentId: uuid(1), method: "tools/list" })]);
    const read = async (minute: number) => {
      later(minute); await c.cycle(); snapshot.ingest(status(c));
      expect(snapshot.rejected).toBe(0);
      expect(c.documents!.status).not.toContain(CANARY);
      return buildTree(snapshot.view().nodes).byId;
    };
    const first = await read(0);
    const a = first.get(id)!;
    expect(first.has("client/sf-claude")).toBe(false);
    expect(a).toMatchObject({ gatewayName: "sf-claude", codingType: "Claude Code", machine: "CODE-FACTORY", machineByFactory: true,
      toolsCount: 31, profileToolsCount: 60, lastUsedAt: ago(1), codingAccess: { skillsCount: 2, skills: ["Review", "Test"], mcpGap: "partial" },
      codingLog: { calls: 3, failed: 1, unclear: 1 }, codingDayGap: "unattributed" });
    expect(a.codingDay).toBeUndefined();
    expect(codingStatus(a, T0)).toMatchObject({ state: "unknown", working: false });
    expect(first.get("client/sf-codex")).toMatchObject({ toolsCount: 60, machine: "custom-vm", codingAccess: { skillsCount: 2 } });
    expect(first.get("client/sf-codex")?.machineByFactory).toBeUndefined();
    expect(JSON.stringify(a)).not.toContain(uuid(1));
    tools = 19;
    routes[`/arch/api/agents/${uuid(1)}/skills`] = () => ({ status: 403, body: { message: CANARY } });
    routes["/arch/api/statistics/agent-usage"] = () => ({ status: 403 });
    routes["/arch/api/mcp-tool-calls"] = () => ({ status: 503 });
    const refused = (await read(1)).get(id)!;
    expect(refused).toMatchObject({ toolsCount: 19, codingAccess: { skillsGap: "denied" }, codingLogGap: "unreachable", codingDayGap: "denied" });
    expect(refused.codingLog).toBeUndefined();
    expect(refused.codingAccess?.skillsCount).toBeUndefined();
    expect(refused.codingAccess?.skills).toBeUndefined();
    tools = 0;
    routes[`/arch/api/agents/${uuid(1)}/skills`] = () => ({ body: { skills: [], mcpSkills: [], accessAllSkills: false } });
    const empty = (await read(2)).get(id)!;
    expect(empty).toMatchObject({ toolsCount: 0, codingAccess: { skillsCount: 0, skills: [], mcp: [] } });
  });

  it("keeps legacy CodeDen identity in an older snapshot without guessing a machine from an sf- prefix", () => {
    const keeper = new SnapshotKeeper();
    const worker = (slug: string, extra = {}) => ({ id: `client/${slug}`, label: slug, kind: "agent", factory: "codeden",
      parentId: "factory/codeden", observedAt: ago(0), state: "ok", catalogOnly: true, ...extra });
    keeper.ingest({ version: 1, generatedAt: ago(0), nodes: [
      { id: "factory/codeden", label: "kokimoto-SF", factory: "codeden", kind: "system", state: "ok", observedAt: ago(0) },
      worker("sf-claude", { toolsCount: 31 }), worker("sf-unlisted"), worker("sf-codex", { gatewayAmbiguous: true }),
      worker("sf-cursor", { machine: "other" }),
    ] });
    const data = buildTree(keeper.view().nodes).byId;
    expect(data.get("client/sf-claude")).toMatchObject({ toolsCount: 31, codingType: "Claude Code", gatewayName: "sf-claude", machine: "CODE-FACTORY" });
    expect(data.get("client/sf-unlisted")?.machine).toBeUndefined();
    expect(data.get("client/sf-codex")?.machine).toBeUndefined();
    expect(data.get("client/sf-cursor")?.machine).toBe("other");
  });

  it("keeps the registered factory in its slot with a stopped LXC and no active gateway, without putting it into the garage", async () => {
    const { c } = start();
    const data = [agent(1, "sf-claude", { agentType: "mcp_gateway", slug: "sf-claude" })];
    routes["/arch/api/agents"] = () => ({ body: { data, pagination: {} } });
    const snapshot = new SnapshotKeeper();
    const read = async (n: number) => {
      later(n); await c.cycle(); snapshot.ingest(status(c));
      const tree = buildTree(snapshot.view().nodes);
      const factory = tree.byId.get("factory/marshal");
      expect(factory).toBeDefined();
      expect(factory?.garageId).toBeUndefined();
      expect(snapshot.view().links.some((r) => r.to === factory?.id)).toBe(false);
      expect(feed(c).items.some((r) => r.nodeId === factory?.id && String(r.id).startsWith("garage/"))).toBe(false);
      return factoryView(tree, factory!, Date.now());
    };
    expect(await read(0)).toMatchObject({ state: "stopped", working: false, total: 0, label: "Спряна" });
    expect(await read(1)).toMatchObject({ state: "stopped", total: 0 });
    data.push(agent(2, "Legacy", { agentType: "mcp_gateway", slug: "marshal-legacy", factory: "marshal", enabled: false }));
    expect(await read(2)).toMatchObject({ state: "stopped", total: 1 });
    routes["/prox/api2/json/cluster/resources"] = () => ({ status: 503 });
    expect(await read(3)).toMatchObject({ state: "unknown", working: false });
    routes["/prox/api2/json/cluster/resources"] = () => ({ body: { data: [{ type: "node", node: "test", status: "online" },
      { vmid: 118, type: "qemu", node: "test", name: "another", status: "stopped" }] } });
    expect(await read(4)).toMatchObject({ state: "unknown" });
  });

  it("distinguishes a contradictory zero from measured zero and from the count of standalone coders", async () => {
    const { c } = start();
    const entries = [agent(1, "sf-claude", { slug: "sf-claude", agentType: "mcp_gateway", toolsCount: 0 }),
      agent(2, "External", { agentType: "mcp_gateway", slug: "external", labels: [{ key: "codingAgentId", value: "outside" }, { key: "machine", value: "vm-7" }] }),
      agent(3, "Agent", { metadata: { codingAgentId: "outside" } })];
    routes["/arch/api/agents"] = (req) => ({ body: { data: req.url?.includes("ids=") ? [{ id: uuid(1), toolsCount: 31, tools: [] }] : entries, pagination: {} } });
    routes[`/arch/api/agents/${uuid(1)}/skills`] = () => ({ body: { skillIds: [], skills: [{ name: "First" }, { name: "Second" }], mcpSkills: [] } });
    await c.cycle();
    expect(find(c, "client/sf-claude")).toMatchObject({ toolsCount: 0, codingAccess: { toolsCount: 31, skillsGap: "unreadable" } });
    routes["/arch/api/agents"] = (req) => ({ body: { data: req.url?.includes("ids=") ? [{ id: uuid(1), toolsCount: 0, tools: [{ catalogId: uuid(1) }] }] : entries, pagination: {} } });
    later(1); await c.cycle();
    expect(find(c, "client/sf-claude")).toMatchObject({ codingAccess: { toolsGap: true } });
    expect(status(c).nodes.filter((n) => n.factory === "unassigned" && n.kind === "agent")).toHaveLength(1);
    expect(status(c).nodes.filter((n) => n.factory === "codeden" && n.kind === "agent")).toHaveLength(1);
  });

  it("groups 50 dedicated gateways and profiles on six machines once, measures real work and parks only one VM", async () => {
    const { c } = start();
    const k = new SnapshotKeeper();
    const gateway = (i: number) => agent(i, `CLI ${i}`, { agentType: "mcp_gateway", slug: `gw-${i}`, lastUsedAt: ago(0.5),
      status: i === 50 ? "error" : "busy", lastSessionAt: i === 3 ? ago(1) : undefined,
      labels: [{ key: "codingAgentId", value: `worker-${i}` }, { key: "codingType", value: i % 2 ? "Pi CLI" : "Codex CLI" },
        { key: "machine", value: `vm-${(i - 1) % 6}` }, { key: "unrelated", value: CANARY }] });
    const people = Array.from({ length: 50 }, (_, i) => gateway(i + 1));
    const profiles = people.map((_, i) => agent(100 + i, `Worker ${i + 1}`, { metadata: { codingAgentId: `worker-${i + 1}` } }));
    routes["/arch/api/agents"] = (req) => {
      const params = new URL(req.url!, base).searchParams;
      const ids = params.get("ids")?.split(",");
      if (ids) return { body: { data: ids.map((id) => ({ id, toolsCount: 1, tools: [{ catalogId: uuid(1), name: CANARY, configuration: CANARY }] })) } };
      return { body: { data: [...people, ...profiles], pagination: {} } };
    };
    routes[`/arch/api/agents/${uuid(1)}/skills`] = () => ({ body: { skills: [{ name: "Review", body: CANARY }], mcpSkills: [], accessAllSkills: false } });
    routes["/arch/api/statistics/overview"] = () => ({ body: { totalRequests: 20, totalTokens: 5000, totalCost: 10 } });
    routes["/arch/api/statistics/agent-usage"] = () => ({ body: { totals: { requests: 20 }, data: [
      { agentId: uuid(1), sessions: 2, failedRequests: 1, totalTokens: 1234, billedCost: 0.31, subscriptionCost: 0.9, toolCalls: 4 },
      { agentId: null, agentName: "Worker 2", billedCost: 50, totalTokens: 4000 },
    ] } });
    let power = "running";
    routes["/prox/api2/json/cluster/resources"] = () => ({ body: { data: [{ type: "node", node: "lab", status: "online" },
      { type: "qemu", name: "vm-1", node: "lab", status: power, vmid: 120 }] } });
    allow([call(1, -1, { agentId: uuid(1) }), call(2, -3, { agentId: uuid(2), method: "tools/list" }),
      call(3, -300, { agentId: uuid(103) }), call(4, -301, { agentId: uuid(5) })]);
    const read = async (minute: number) => {
      later(minute); await c.cycle(); k.ingest(status(c));
      expect(k.rejected).toBe(0);
      expect(c.documents!.status).not.toMatch(/LEAK-CANARY|codingAgentId|gatewayKey|worker-1"/);
      const tree = buildTree(k.view().nodes);
      return { tree, icon: factoryView(tree, tree.byId.get("factory/unassigned")!, Date.now())! };
    };
    const { tree, icon } = await read(0);
    expect(icon).toMatchObject({ total: 50, activeCount: 3, problems: 1 });
    expect(new Set(icon.members.map((m) => m.node.machine)).size).toBe(6);
    expect(icon.members[0]?.node.label).toBe("Worker 50");
    expect(tree.top.filter((r) => r.factory || r.id.startsWith("client/"))).toHaveLength(1);
    const first = tree.byId.get(`archestra/agent/${uuid(100)}`)!;
    expect(first).toMatchObject({ machine: "vm-0", codingType: "Pi CLI", codingDay: { totalTokens: 1234, billedCost: 0.31, subscriptionCost: 0.9 },
      codingAccess: { mcp: ["GitHub"], skills: ["Review"] } });
    const second = tree.byId.get(`archestra/agent/${uuid(101)}`)!;
    expect(second.codingDay).toBeUndefined();
    expect(codingStatus(second, T0).working).toBe(false); // process, lastUsedAt, tools/list are not work
    expect(seen.filter((r) => r.path.startsWith("/arch/api/agents/"))).toHaveLength(8); // bounded, rotated, not 50
    allow([]); // the real call is no longer on the first log page
    power = "stopped";
    expect((await read(1)).icon.activeCount).toBe(2);
    const stopped = await read(2);
    expect(stopped.icon.total).toBe(50);
    expect(stopped.icon.members.filter((m) => m.state === "stopped")).toHaveLength(9);
    expect([...stopped.tree.byId.values()].filter((n) => n.garageId === n.id).map((n) => n.id)).toEqual(["machine/vm-1"]);
    expect(feed(c).items.filter((item) => String(item.id).startsWith("garage/"))).toHaveLength(1);
    power = "running";
    await read(3); await read(4);
    expect((await read(5)).icon).toMatchObject({ total: 50, activeCount: 0 });
    expect(k.view().nodes.some((n) => n.garageId)).toBe(false);
  });

  it("does not guess an origin or charge a shared gateway twice, and rejects a label as session evidence", async () => {
    const { c } = start();
    const shared = agent(1, "Shared", { agentType: "mcp_gateway", codingType: "Codex", slug: "shared", machine: "shared-vm" });
    const workers = [2, 3].map((i) => agent(i, `CLI ${i}`, { codingAgentId: `id-${i}`, gatewayId: uuid(1), codingType: "Codex", labels: { lastSessionAt: ago(1) } }));
    const duplicate = [4, 5].map((i) => agent(i, `Duplicate ${i}`, { agentType: "mcp_gateway", codingAgentId: "same", machine: `machine-${i}` }));
    routes["/arch/api/agents"] = () => ({ body: { data: [shared, ...workers, ...duplicate], pagination: {} } });
    allow([call(1, -10, { agentId: uuid(1) })]);
    await c.cycle();
    const agents = status(c).nodes.filter((r) => r.kind === "agent" && r.factory);
    expect(agents).toHaveLength(3);
    expect(agents.every((r) => !r.machine && !r.codingDay && !r.lastWorkAt)).toBe(true);
  });

  it("parks on two fresh readings only, survives an outage and restart, and notifies once per transition", async () => {
    const dir = mkdtempSync(join(tmpdir(), "garage-"));
    const config = { STATE_DIRECTORY: dir, COLLECTOR_GUESTS: "161=client/qm", COLLECTOR_QUIET: "coolify,nod,brain,openmausbot" };
    let { c } = start(config);
    const snapshot = new SnapshotKeeper();
    const clients = ["TrueForge", "QM", "sf-claude", "sf-codex"].map((name, i) => agent(i + 1, name,
      { agentType: "mcp_gateway", slug: name.toLowerCase(), factoryStatus: i > 1 ? "stopped" : undefined }));
    routes["/arch/api/agents"] = () => ({ body: { data: clients, pagination: { hasNext: false } } });
    const cycle = async (minute: number, power: string) => {
      later(minute);
      routes["/prox/api2/json/cluster/resources"] = () => power === "offline" ? { status: 503 } : { body: { data: [
        { type: "node", node: "lab", status: "online" },
        ...["trueforge", "exception", "CODE-FACTORY", "brain", "Nod", "OpenMausBot", "qm"].map((name, i) => ({
          type: i === 0 ? "qemu" : "lxc", vmid: 160 + i, node: "lab", name, status: i === 6 ? "running" : power,
        })),
      ] } };
      await c.cycle();
      snapshot.ingest(status(c));
      expect(snapshot.rejected).toBe(0);
      const { nodes } = snapshot.view();
      expect(nodes.filter((n) => n.id.startsWith("coolify/") && n.garageId)).toHaveLength(0);
      return nodes.filter((n) => n.garageId === n.id).map((n) => n.id).sort();
    };
    const entries = ["client/qm", "factory/codeden", "trueforge"];
    const alerts = () => feed(c).items.filter((i) => String(i.id).startsWith("garage/"));
    expect(await cycle(0, "running")).toEqual([]);
    expect(find(c, "coolify")?.state).toBe("blocked");
    expect(await cycle(1, "stopped")).toEqual([]);
    expect(find(c, "client/qm")).toMatchObject({ power: "unknown", powerGap: "confirm_stop" });
    expect(find(c, "brain")).toMatchObject({ state: "blocked", independentFault: true });
    for (const id of ["nod", "openmausbot"]) expect(find(c, id)).toMatchObject({ state: "stopped", active: false });
    expect(await cycle(2, "offline")).toEqual([]);
    expect(await cycle(3, "stopped")).toEqual([]);
    expect(await cycle(4, "stopped")).toEqual(entries);
    expect(find(c, "trueforge")?.stoppedSince).toBe(ago(-3));
    expect(find(c, "client/sf-claude")?.garageId).toBe("factory/codeden");
    expect(alerts().map((i) => i.nodeId).sort()).toEqual(entries);
    c = start(config).c;
    expect(await cycle(5, "offline")).toEqual(entries);
    expect(find(c, "client/qm")).toMatchObject({ powerGap: "source" });
    expect(snapshot.view().nodes.filter((n) => n.garageId).every((n) => stateOf(n, Date.now()) === "unknown")).toBe(true);
    expect(await cycle(6, "running")).toEqual(entries);
    expect(find(c, "client/qm")).toMatchObject({ powerGap: "confirm_start" });
    expect(await cycle(7, "stopped")).toEqual(entries);
    expect(await cycle(8, "running")).toEqual(entries);
    expect(await cycle(9, "running")).toEqual([]);
    expect(find(c, "client/qm")).not.toHaveProperty("powerGap");
    expect(alerts()).toHaveLength(3);
    expect(await cycle(10, "stopped")).toEqual([]);
    expect(await cycle(11, "stopped")).toEqual(entries);
    expect(new Set(alerts().map((i) => i.id)).size).toBe(6);
    expect(c.documents!.status).not.toContain("exception");
  });

  it("discovers a gateway on the next cycle, never parks by a partial/ambiguous name or a template", async () => {
    const { c } = start();
    const k = new SnapshotKeeper();
    const poller = new Poller("optional", async () => status(c), k);
    await c.cycle(); await poller.refresh();
    const names = ["New", "Same", "Base"];
    routes["/arch/api/agents"] = () => ({ body: { data: names.map((name, i) => agent(i + 1, name,
      { agentType: "mcp_gateway", slug: name.toLowerCase() })), pagination: {} } });
    routes["/prox/api2/json/cluster/resources"] = () => ({ body: { data: [{ type: "node", node: "lab", status: "online" },
      ...["new-old", "same", "Same", "Base"].map((name, i) => ({ type: "lxc", name, node: "lab", status: "stopped", vmid: 900 + i, template: i === 3 ? 1 : 0 })),
    ] } });
    vi.setSystemTime(T0 + POLL_MS - 1); await poller.refresh();
    later(1); await c.cycle(); await poller.refresh();
    later(1.5); await poller.refresh();
    const clients = k.view().nodes.filter((n) => names.includes(n.label));
    expect(clients).toHaveLength(3);
    expect(clients.find(n => n.label === "Same")).toMatchObject({ powerGap: "ambiguous" });
    expect(clients.find(n => n.label === "New")).toMatchObject({ powerGap: "name" });
    expect(clients.find(n => n.label === "Base")).toMatchObject({ powerGap: "name" });
    expect(Date.now() - T0).toBeLessThanOrEqual(120_000);
    expect(clients.every((n) => stateOf(n, Date.now()) === "unknown")).toBe(true);
    later(2); await c.cycle(); await poller.refresh();
    expect(k.view().nodes.some((n) => n.garageId)).toBe(false);
  });

  it("a client that used its gateway gets the stream, and 9Router never has a line", async () => {
    const { c } = start();
    routes["/arch/api/internal_mcp_catalog"] = () => ({ body: [catalog(1, "GitHub"), catalog(2, "9router")] });
    const agents = (seen: string) => { routes["/arch/api/agents"] = () => ({ body: { data: [agent(201, "QM", { agentType: "mcp_gateway", slug: "qm", lastUsedAt: seen })], pagination: { hasNext: false } } }); };
    agents(ago(5));
    await c.cycle();
    agents(ago(-0.5));
    later(1);
    await c.cycle();
    expect(line(c, "client/qm")).toMatchObject({ active: true });
    expect(line(c, "ninerouter")).toBeUndefined();
  });

  it("does not take its calls from before a restart for traffic", async () => {
    const dir = mkdtempSync(join(tmpdir(), "collector-"));
    await start({ STATE_DIRECTORY: dir }).c.cycle();
    used(2, 1);
    later(1);
    const again = start({ STATE_DIRECTORY: dir }).c;
    await again.cycle();
    expect(find(again, hindsight)).toMatchObject({ active: false });
  });
});

describe("collector: when something cannot be read", () => {
  const run = async (c: Collector, from: number, to: number) => {
    for (let m = from; m <= to; m++) { later(m); await c.cycle(); }
  };

  it.each(["nocodb__listworkspaces", "nocodb__listbases"])("Register retries %s once before reporting a problem", async (tool) => {
    const { c } = start();
    const changes = () => feed(c).items.filter(i => i.nodeId === "register").map(i => i.transition);
    const poll = async (minute: number, failures: number) => {
      let calls = 0;
      routes["/arch/v1/mcp/live-os-collector-2"] = (req, body) => {
        const { id, params } = JSON.parse(body);
        if (params.name === tool && ++calls <= failures) {
          return tool === "nocodb__listworkspaces" ? { status: 504 } : { body: { jsonrpc: "2.0", id, result: { isError: true } } };
        }
        return gateway(req, body);
      };
      later(minute); await c.cycle();
      expect(calls).toBe(failures ? 2 : 1);
    };

    await poll(0, 0); // Establish a healthy baseline: the first observation alone never emits a change.
    await poll(1, 1);
    expect(find(c, "register")).toMatchObject({ state: "ok", observedAt: ago(-1) });
    expect(changes()).toEqual([]);
    await poll(2, 2);
    expect(find(c, "register")).toMatchObject({ state: "blocked", problemSince: ago(-2) });
    expect(changes()).toEqual(["problem"]);
    await poll(3, 0);
    expect(changes()).toEqual(["recovered", "problem"]);
  });

  it("a silent system: old rows age, it is stopped after 3 misses, then recovers", async () => {
    const { c, log } = start();
    await c.cycle();
    routes["/cool/api/v1/resources"] = () => ({ status: 502, body: { error: CANARY } });
    await run(c, 1, 2);
    // Last known state stays, with its real age: red for the security alert.
    expect(find(c, "coolify")).toMatchObject({ state: "blocked", blockedReason: expect.stringContaining("Сигурност:"), observedAt: ago(0) });
    await run(c, 3, 4);
    expect(find(c, "coolify")).toMatchObject({ state: "blocked", blockedReason: "Не отговаря на събирача.", observedAt: ago(-4) });
    expect(find(c, "coolify/app/a1b2c3d4")).toMatchObject({ observedAt: ago(0) }); // kept, with its real age
    expect(feed(c).items.filter((i) => String(i.id).startsWith("collector/"))).toMatchObject([{ channel: "alerts", nodeId: "coolify", title: "Няма данни от Coolify", occurredAt: ago(-1) }]);
    delete routes["/cool/api/v1/resources"];
    routes["/cool/api/v1/resources"] = () => ({ body: [] });
    await run(c, 5, 5);
    // It answers again: fresh data, still red for the security alert.
    expect(find(c, "coolify")).toMatchObject({ state: "blocked", blockedReason: expect.stringContaining("Сигурност:"), observedAt: ago(-5) });
    expect(log.filter((line) => !line.includes("archestra-"))).toEqual(["[collector] coolify: unreachable, answered 502", "[collector] coolify: works again"]);
  });

  const news = (c: Collector) => feed(c).items.filter((i) => String(i.id).startsWith("change/") && i.nodeId === "trueforge").map((i) => [i.title, i.level, i.occurredAt]);

  it("losing the network is no recovery: only a new answer from the system itself is", async () => {
    const { c } = start();
    const real = { ...routes };
    const silence = (on: boolean, but = "") => { for (const path of Object.keys(real)) routes[path] = on && path !== but ? () => ({ status: 502 }) : real[path]!; };
    const forge = "/forge/api/v1/agents";
    await c.cycle();
    routes[forge] = () => ({ status: 502 });
    await run(c, 1, 3);
    const incident = ["TrueForge: има проблем", "blocked", ago(-3)];
    expect(news(c)).toEqual([incident]);
    silence(true); // now nobody answers
    await run(c, 4, 8);
    expect(find(c, "trueforge")).toMatchObject({ observedAt: ago(0) }); // the map still ages from the last real answer
    expect(news(c)).toEqual([incident]);
    silence(false);
    routes[forge] = () => ({ status: 502 }); // the others are back, TrueForge is not
    await run(c, 9, 12);
    expect(news(c)).toEqual([incident]);
    routes[forge] = () => ({ status: 403 }); // it answers, but we still see nothing
    await run(c, 13, 13);
    expect(news(c)).toEqual([incident]);
    routes[forge] = real[forge]!;
    await run(c, 14, 14);
    expect(news(c)).toEqual([["TrueForge: отново е наред", "info", ago(-14)], ["TrueForge: има проблем", "attention", ago(-3)]]);
  });

  it("Coolify without its security list is no recovery", async () => {
    const { c } = start();
    const path = "/cool/api/v1/vulnerabilities";
    const real = routes[path]!;
    const titles = () => feed(c).items.filter((i) => i.nodeId === "coolify").map((i) => i.title);
    await c.cycle();
    routes[path] = () => ({ status: 502 });
    await run(c, 1, 1);
    expect(find(c, "coolify")).toMatchObject({ state: "ok", issues: 1 });
    expect(find(c, "coolify")).not.toHaveProperty("unproven");
    expect(titles()).toEqual([]);
    routes[path] = real;
    await run(c, 2, 2);
    expect(titles()).toEqual([]);
    routes[path] = () => ({ body: { resources: [] } });
    await run(c, 3, 3);
    // An empty coverage report over a non-empty runtime is not evidence that the previous alert was cleared.
    expect(titles()).toEqual([]);
    routes[path] = () => ({ body: { resources: [{ uuid: "b1b2c3d4", security: { status: "ok" } }] } });
    await run(c, 4, 4);
    expect(titles()).toEqual(["Coolify: отново е наред"]);
  });

  it("a refused key is our problem, not a stopped system", async () => {
    const { c } = start();
    await c.cycle();
    for (const path of ["agents", "internal_mcp_catalog", "mcp_server"]) routes[`/arch/api/${path}`] = () => ({ status: 403 });
    routes["/arch/v1/mcp/live-os-collector-2"] = () => ({ status: 403 });
    await run(c, 1, 5);
    expect(find(c, "archestra")).toMatchObject({ state: "ok", observedAt: ago(0) });
    const view = new SnapshotKeeper();
    view.ingest(status(c), Date.now());
    expect(stateOf(view.view().nodes.find((n) => n.id === "archestra")!, Date.now())).toBe("unknown");
    expect(feed(c).items.filter((i) => String(i.body).includes("отказва ключа"))).toHaveLength(4); // agents, mcp, pillars, board
  });

  it("when nothing answers it is blind, and calls no system stopped", async () => {
    const { c } = start();
    await c.cycle();
    routes = {};
    fake.closeAllConnections();
    await new Promise((resolve) => fake.close(resolve));
    await run(c, 1, 5);
    expect(c.problems).toHaveLength(9); // + board through the gateway
    // Only the last known Coolify security alert stays red, with its old time.
    expect(status(c).nodes.filter((n) => n.state === "blocked" && !String(n.id).includes("/")).map((n) => n.id)).toEqual(["coolify"]);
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
    // A pre-upgrade cache must not reintroduce tool labels, even on a failed first poll.
    const file = join(STATE_DIRECTORY, "state.json");
    const saved = JSON.parse(readFileSync(file, "utf8")) as { memory: [string, { rows: Record<string, unknown>[] }][] };
    saved.memory.find(([name]) => name === "archestra-agents")![1].rows[0]!.toolNames = ["legacy_tool"];
    writeFileSync(file, JSON.stringify(saved));
    routes["/arch/api/agents"] = () => ({ status: 503 });
    routes["/cool/api/v1/resources"] = () => ({ status: 503 });
    const second = start({ STATE_DIRECTORY }).c;
    await second.cycle();
    expect(find(second, `archestra/agent/${uuid(1)}`)?.toolsCount).toBe(6);
    expect(second.documents!.status + readFileSync(file, "utf8")).not.toMatch(/toolNames|legacy_tool/);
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
      { id: "a4", ts: T0 / 1000, type: "task_done", source: "Agent", title: "Готово", body: "" },
    ] });
    expect(items.map((i) => [i.channel, i.level])).toEqual([
      ["reports", "info"], ["alerts", "attention"], ["alerts", "blocked"], ["reports", "info"],
    ]);
    // One unknown type is quarantined and counted; it must not blind the rest (2027-01-01).
    const report = { rejected: 0 };
    expect(readEvents({ events: [
      { id: "a5", ts: T0 / 1000, type: "mystery", title: "?" },
      { id: "a6", ts: T0 / 1000, type: "info", title: "Доклад" },
    ] }, new Set(), report).map((i) => i.id)).toEqual(["notify/a6"]);
    expect(report.rejected).toBe(1);
  });

  it("test events are left out by their capitals or by id, real reports and alarms stay", () => {
    const e = (id: number, title: string, extra: object = {}) => ({ id, ts: T0 / 1000, type: "info", source: "Ops", title, ...extra });
    const kept = readEvents([
      e(1, "TEST: канал"), e(2, "[ТЕСТ] доклад"), e(3, "Notify", { body: "TEST доклад: проба" }), e(4, "Нещо друго"),
      e(5, "Тестовете минаха"), e(6, "Test run finished"), e(7, "Диск", { type: "alarm", body: "TEST диск е пълен" }),
    ], new Set(["4"])).map((i) => i.id);
    expect(kept.sort()).toEqual(["notify/5", "notify/6", "notify/7"]);
  });

  it("probe TEST messages are not shown as reports", () => {
    const items = readEvents({ events: [
      { id: "t1", ts: T0 / 1000, type: "info", source: "Ops", title: "TEST", body: "TEST доклад: проба" },
      { id: "t2", ts: T0 / 1000, type: "info", source: "Ops", title: "Доклад", body: "Готово" },
    ] });
    expect(items.map((i) => i.id)).toEqual(["notify/t2"]);
  });

  it("#205-206: the real shape, without a channel field, reaches Доклади and Учене on the site, and TEST does not", async () => {
    const e = (id: string, type: string, title: string, body: string) => ({ id, ts: T0 / 1000, type, source: "Agent", title, body });
    events = { events: [
      e("seq1", "info", "TEST", "Проба"), e("seq2", "info", "TEST", "Проба"), e("l0", "learning", "TEST урок", "Проба"),
      e("r1", "info", "Дневен преглед", "Готово"), e("l1", "learning", "Днес научихме", "Един урок"), e("a1", "approval_request", "Трябва инструмент", ""),
    ] };
    const { c } = start();
    await c.cycle();
    expect(c.problems).toEqual([]);
    const server = serve(c, READ_KEY);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    vi.stubEnv("LIVEOS_DATA_MODE", "live");
    vi.stubEnv("LIVEOS_ORIGIN", "http://localhost:3000");
    vi.stubEnv("LIVEOS_PASSWORD", "p".repeat(20));
    vi.stubEnv("NOTIFY_FEED_URL", `http://127.0.0.1:${(server.address() as AddressInfo).port}/feed`);
    vi.stubEnv("NOTIFY_READ_KEY", READ_KEY);
    try {
      const { getChannel, getLatest } = await import("@/server/data");
      const shown = async (channel: "alerts" | "reports" | "learning") => {
        const view = await getChannel(channel);
        expect(view).toMatchObject({ mode: "live", source: { state: "ok", rejected: 0 } });
        return view.items.map((i) => [i.id, i.level, i.title, i.body]);
      };
      expect(await shown("learning")).toEqual([["notify/l1", "info", "Днес научихме", "Един урок"]]);
      expect(await shown("reports")).toEqual([["notify/r1", "info", "Дневен преглед", "Готово"]]);
      expect((await shown("alerts")).map(([id]) => id)).toEqual(["notify/a1"]);
      expect((await getLatest()).latest).toMatchObject({ learning: { id: "notify/l1" }, reports: { id: "notify/r1" } });
    } finally {
      vi.unstubAllEnvs();
      server.closeAllConnections();
      server.close();
    }
  });

  it("a report or lesson published again with the same ref_id is shown once, the newest, and nothing else is merged", () => {
    const e = (id: string, seconds: number, ref_id: unknown, extra: object = {}) =>
      ({ id, ts: T0 / 1000 + seconds, type: "info", source: "My Assistant", title: `Доклад ${id}`, body: "", ref_id, ...extra });
    const items = readEvents([
      e("seq10", 0, "report-1"), e("seq11", 60, "report-1"), e("seq12", 30, "report-2"),
      e("other", 1, "report-1", { source: "Researcher" }), e("none1", 2, undefined), e("none2", 3, null), e("none3", 4, " "),
      e("l1", 5, "lesson", { type: "learning" }), e("l2", 6, "lesson", { type: "learning" }),
      ...["alarm", "approval_request", "decision", "task_update"].flatMap((type) => [e(`${type}1`, 7, "same", { type }), e(`${type}2`, 8, "same", { type })]),
    ]);
    expect(items.map((i) => i.id.slice("notify/".length)).sort()).toEqual([
      "alarm1", "alarm2", "approval_request1", "approval_request2", "decision1", "decision2", "l2",
      "none1", "none2", "none3", "other", "seq11", "seq12", "task_update1", "task_update2",
    ]);
    expect(JSON.stringify(items)).not.toContain("ref_id");
  });

  it("never drops an event in silence: broken ones are counted, good ones still read", () => {
    for (const broken of [{}, event(1, { created_at: "yesterday" }), event(1, { channel: "new-channel", level: "info" }), event(1, { id: "" }), null]) {
      const report = { rejected: 0 };
      expect(readEvents([event(2), broken], new Set(), report), JSON.stringify(broken)).toHaveLength(1);
      expect(report.rejected, JSON.stringify(broken)).toBe(1);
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

it("explicit deletion retires a blocked agent and its removed MCP from the very next map", async () => {
  const { c } = start();const keeper = new SnapshotKeeper();
  const agentId = `archestra/agent/${uuid(1)}`;const mcpId = `archestra/mcp/${uuid(1)}`;
  const agents = (flags: object) => () => ({ body: { data: [agent(1, "Pilot", flags)], pagination: { hasNext: false } } });
  routes["/arch/api/agents"] = agents({ status: "blocked", resolvedLlmModelName: "Lab model" });
  await c.cycle();keeper.ingest(status(c));
  expect(find(c, agentId)).toMatchObject({ state: "blocked", modelName: "Lab model" });
  expect(find(c, mcpId)).toBeDefined();
  later(1);routes["/arch/api/agents"] = agents({ status: "deleted" });
  routes["/arch/api/internal_mcp_catalog"] = () => ({ body: [catalog(1, "A", { deletedAt: ago(0) })] });
  await c.cycle();keeper.ingest(status(c));
  expect(keeper.view().nodes.some((n) => n.id === agentId || n.id === mcpId)).toBe(false);
});
it("a single offline physical host is the measured root of the cluster alarm", async () => {
  const { c } = start(); routes["/prox/api2/json/cluster/resources"] = () => ({ body: { data: [{ type: "node", node: "host1", status: "offline" }] } });
  await c.cycle();expect(find(c, "proxmox")).toMatchObject({ blockedBy: "proxmox/host/host1" });
});
it("publishes the observed gateway dependency of an unreadable pillar", async () => {
  const { c } = start();const old = gatewayTools.hindsight__list_documents;
  try {
    gatewayTools.hindsight__list_documents = "unavailable";await c.cycle();
    expect(find(c, "brain")).toMatchObject({ state: "blocked", blockedBy: "archestra" });
  } finally { gatewayTools.hindsight__list_documents = old; }
});
it("a repeated unreachable outage after recovery gets a new stable incident onset", async () => {
  const { c } = start();const path = "/forge/api/v1/agents"; const ok = routes[path]!;
  const failed = () => ({ status: 502 });const at: unknown[] = [];
  for (let i = 0; i < 9; i++) {
    routes[path] = i === 0 || i === 5 ? ok : failed;later(i);await c.cycle();
    const r = find(c, "trueforge"); if (r?.state === "blocked") at.push(r.problemSince);
  }
  expect(at).toEqual([ago(-1), ago(-1), ago(-6)]);
});

it("keeps an untitled lesson after its heading boundary, with a finite body", () => {
  const message = "Урок. ".repeat(70) + "Действителен край.";
  const event = { id: "l7", ts: T0 / 1000, type: "learning", source: "QA", message };
  const [lesson] = readEvents([event]);
  expect(lesson!.title).toHaveLength(200);
  expect(lesson!.body).toEqual(message);
  expect(readEvents([{ ...event, message: message.repeat(10) }])[0]!.body).toHaveLength(4000);
});
