import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { type IncomingHttpHeaders, type Server, createServer } from "node:http";
import { type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { AnswerChecks, aliases } from "../../collector/answers.mts";
import { readProxyConfig, serveProxy } from "../../collector/probe-proxy.mts";
import type { Row } from "../../collector/readers.mts";

const CANARY = "LEAK-CANARY";
const [KEY, UPSTREAM_KEY] = [randomUUID(), randomUUID()];
const LIST = [
  { node: "ninerouter/combo/Workers", route: "Workers", cost: "free" },
  { node: "archestra/agent/check", route: "check", cost: "free" },
  { node: "ninerouter/model/lab", route: "lab", cost: "free" },
];
interface Asked { headers: IncomingHttpHeaders; body: { messages: { content: string }[] } }
let dir: string, env: Record<string, string>, asked: Asked[], log: string[], clock: number;
let answer: (a: Asked) => { status?: number; body?: unknown; raw?: string; headers?: Record<string, string> };
let servers: Server[], address: string;

const listen = async (s: Server) => {
  servers.push(s);
  await new Promise<void>((resolve) => s.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${(s.address() as AddressInfo).port}`;
};
const file = (name: string, text: string) => { writeFileSync(join(dir, name), text); return join(dir, name); };

beforeEach(async () => {
  [dir, servers, asked, log, clock] = [mkdtempSync(join(tmpdir(), "proxy-")), [], [], [], 0];
  // As 9Router: the name of the model behind the combo.
  answer = (a) => ({ body: { model: "agnes", choices: [{ finish_reason: "stop", message: { role: "assistant", content: a.body.messages[0]!.content.split(": ")[1] } }] } });
  const upstream = await listen(createServer(async (req, res) => {
    let text = "";
    for await (const chunk of req) text += chunk;
    const one = { headers: req.headers, body: JSON.parse(text) as Asked["body"] };
    asked.push(one);
    const { status = 200, body, raw, headers } = answer(one);
    res.writeHead(status, headers).end(raw ?? JSON.stringify(body));
  }));
  env = {
    PROBE_PROXY_UPSTREAM_URL: `${upstream}/v1/chat/completions`, PROBE_PROXY_KEY_FILE: file("client", `${KEY}\n`),
    PROBE_PROXY_UPSTREAM_KEY_FILE: file("up", UPSTREAM_KEY), PROBE_PROXY_ALLOWLIST_FILE: file("list", JSON.stringify(LIST)),
  };
  address = await listen(serveProxy(readProxyConfig(env), (line) => log.push(line), () => clock));
});
afterEach(() => {
  for (const s of servers) { s.closeAllConnections(); s.close(); }
  rmSync(dir, { recursive: true, force: true });
});

const good = { model: "Workers", messages: [{ role: "user", content: "Reply only: OK12ab" }], max_tokens: 8, stream: false, store: false, tool_choice: "none", temperature: 0 };
const post = (body: unknown = good, key: string = KEY, path = "/v1/chat/completions") =>
  fetch(address + path, { method: "POST", headers: { Authorization: `Bearer ${key}` }, body: typeof body === "string" ? body : JSON.stringify(body) });

it("asks 9Router with its own key and confirms the route", async () => {
  const reply = await post();
  expect([reply.status, reply.headers.get("x-liveos-route")]).toEqual([200, "Workers"]);
  expect(await reply.json()).toMatchObject({ model: "agnes", choices: [{ message: { content: "OK12ab" } }] });
  expect(asked).toHaveLength(1);
  expect(asked[0]!.headers).toMatchObject({ authorization: `Bearer ${UPSTREAM_KEY}`, "x-liveos-probe": "1" });
  expect(asked[0]!.body).toEqual({ model: "Workers", messages: good.messages, max_tokens: 8, temperature: 0, stream: false });
  expect(log).toEqual([expect.stringMatching(/^\[probe-proxy\] Workers: answered, \d+ ms$/)]);
});

it("refuses a wrong key, another path and another method without a word to 9Router", async () => {
  for (const key of ["", "x", UPSTREAM_KEY, `${KEY}x`]) expect((await post(good, key)).status).toBe(401);
  expect((await fetch(`${address}/v1/chat/completions`, { method: "POST" })).status).toBe(401);
  expect((await post(good, KEY, "/v1/models")).status).toBe(404);
  expect((await fetch(`${address}/v1/chat/completions`, { headers: { Authorization: `Bearer ${KEY}` } })).status).toBe(405);
  expect(asked).toEqual([]);
});

it("lets through only a combo of the allowlist: no other combo, no agent, no single model", async () => {
  for (const model of ["Brain", "workers", "check", "lab", "ninerouter/combo/Workers"]) expect((await post({ ...good, model })).status, model).toBe(403);
  expect(asked).toEqual([]);
});

it("refuses everything that is not the tiny question", async () => {
  const user = good.messages[0]!;
  const bad: [string, unknown][] = [
    ["not JSON", "{"], ["list", []], ["too big", "x".repeat(5000)], ["no model", { ...good, model: undefined }],
    ["two messages", { ...good, messages: [user, user] }], ["no message", { ...good, messages: [] }], ["system", { ...good, messages: [{ ...user, role: "system" }] }],
    ["long", { ...good, messages: [{ ...user, content: "x".repeat(65) }] }], ["empty", { ...good, messages: [{ ...user, content: " " }] }],
    ["a general question", { ...good, messages: [{ ...user, content: "What is 2+2?" }] }],
    ["another marker", { ...good, messages: [{ ...user, content: "Reply only: hello" }] }],
    ["marker with words after", { ...good, messages: [{ ...user, content: "Reply only: OK12ab please" }] }],
    ["parts", { ...good, messages: [{ ...user, content: [{ type: "text", text: "x" }] }] }], ["message field", { ...good, messages: [{ ...user, name: "x" }] }],
    ["9 tokens", { ...good, max_tokens: 9 }], ["no limit", { ...good, max_tokens: undefined }], ["0 tokens", { ...good, max_tokens: 0 }], ["text limit", { ...good, max_tokens: "8" }],
    ["stream", { ...good, stream: true }], ["stream not said", { ...good, stream: undefined }], ["store", { ...good, store: true }],
    ["tools", { ...good, tools: [] }], ["tool choice", { ...good, tool_choice: "auto" }], ["unknown field", { ...good, max_completion_tokens: 9000 }],
  ];
  for (const [name, body] of bad) expect((await post(body)).status, name).toBe(400);
  expect(asked).toEqual([]);
  expect((await post()).status).toBe(200); // a refused question takes no slot
});

it("passes one question a minute, for everyone together, also after a failure", async () => {
  answer = () => ({ status: 500 });
  expect((await post()).status).toBe(502);
  clock = 59_001;
  const early = await post();
  expect([early.status, early.headers.get("retry-after")]).toEqual([429, "1"]);
  clock = 60_000;
  expect((await post()).status).toBe(502);
  expect(asked).toHaveLength(2);
});

it("a failure of 9Router is a bare 502, and a refusal is marked as one", async () => {
  // Follows the redirect with method and body, if anybody does. One to another server, one back to 9Router.
  let followed = 0;
  const elsewhere = await listen(createServer((_req, res) => { followed++; res.end("{}"); }));
  const cases: [string, ReturnType<typeof answer>, string | null][] = [
    ["down", { status: 503, body: { error: CANARY } }, null],
    ["key", { status: 401, body: { error: CANARY } }, "refused"],
    ["limit", { status: 429, body: { error: CANARY } }, "refused"],
    ["redirect", { status: 307, raw: CANARY, headers: { location: `${elsewhere}/v1/chat/completions` } }, "refused"],
    ["redirect home", { status: 307, raw: CANARY, headers: { location: "/v1/chat/completions" } }, "refused"],
    ["error in 200", { body: { error: { message: CANARY } } }, "refused"],
    ["not JSON", { raw: CANARY }, "refused"],
    ["too long", { body: { text: "x".repeat(17_000) } }, "refused"],
  ];
  for (const [name, given, mark] of cases) {
    answer = () => given;
    clock += 60_000;
    const reply = await post();
    expect([reply.status, reply.headers.get("x-liveos-upstream"), reply.headers.get("x-liveos-route"), await reply.text()], name).toEqual([502, mark, null, '{"error":"upstream"}']);
  }
  expect(followed).toBe(0);
  expect(asked).toHaveLength(cases.length); // one question each, also for the redirect back to the same server
  const said = log.join("\n");
  for (const secret of [CANARY, KEY, UPSTREAM_KEY]) expect(said).not.toContain(secret);
});

it("lights a combo up in the collector, and a refusal stays unknown instead of a problem", async () => {
  const node = LIST[0]!.node;
  const row: Row = { id: node, kind: "model", state: "ok" };
  const plan = { url: `${address}/v1/chat/completions`, key: KEY, paid: false, aliases: aliases([LIST[0]]) };
  const now = Date.now(), day = 24 * 3600_000;
  const checks = new AnswerChecks();
  await checks.tick(plan, [row], now, () => true);
  expect(checks.project(row, now)).toMatchObject({ state: "ok", answerCheck: { outcome: "answered" } });
  for (const [n, status] of [[1, 429], [2, 429], [3, 501], [4, 501]] as const) {
    answer = () => ({ status, body: { error: CANARY } });
    clock += 60_000;
    await checks.tick(plan, [row], now + n * day, () => true);
    expect(checks.project(row, now + n * day)).toMatchObject({ state: "ok", unproven: true, answerCheck: { outcome: "unavailable" } });
  }
  expect(asked).toHaveLength(5);
});

it("says 501 when 9Router says it, without its words", async () => {
  answer = () => ({ status: 501, body: { error: CANARY } });
  const reply = await post();
  expect([reply.status, reply.headers.get("x-liveos-route"), await reply.text()]).toEqual([501, null, '{"error":"unsupported"}']);
});

it("a paid route needs the operator's yes at this door too, and then one slot in six hours", async () => {
  const paid = { ...good, model: "Paid" };
  const list = file("paid-list", JSON.stringify([...LIST, { node: "ninerouter/combo/Paid", route: "Paid", cost: "metered" }]));
  const shut = await listen(serveProxy(readProxyConfig({ ...env, PROBE_PROXY_ALLOWLIST_FILE: list }), () => {}, () => clock));
  const ask = (at: string) => fetch(`${at}/v1/chat/completions`, { method: "POST", headers: { Authorization: `Bearer ${KEY}` }, body: JSON.stringify(paid) });
  expect((await ask(shut)).status).toBe(403);
  expect(asked).toEqual([]);
  const open = await listen(serveProxy(readProxyConfig({ ...env, PROBE_PROXY_ALLOWLIST_FILE: list, PROBE_PROXY_ALLOW_METERED: "yes" }), () => {}, () => clock));
  expect((await ask(open)).status).toBe(200);
  clock += 60_000; // the minute is over, the paid budget is not
  expect((await ask(open)).status).toBe(429);
  clock += 6 * 3600_000;
  expect((await ask(open)).status).toBe(200);
  expect(asked).toHaveLength(2);
});

it("does not start with unsafe settings", () => {
  const start = (extra: Record<string, string>) => () => readProxyConfig({ ...env, ...extra });
  for (const host of ["0.0.0.0", "::", "8.8.8.8", "ops.example.com"]) expect(start({ PROBE_PROXY_HOST: host }), host).toThrow("PROBE_PROXY_HOST");
  for (const host of ["127.0.0.1", "100.64.0.1"]) expect(start({ PROBE_PROXY_HOST: host })().host).toBe(host);
  const url = "https://router.example.com/v1/chat/completions";
  for (const bad of ["", url.replace("https", "http"), url.replace("//", "//u:p@"), `${url}?key=1`, "https://router.example.com/v1/models"]) {
    expect(start({ PROBE_PROXY_UPSTREAM_URL: bad }), bad).toThrow("PROBE_PROXY_UPSTREAM_URL");
  }
  expect(start({ PROBE_PROXY_KEY_FILE: file("short", "short") })).toThrow("32");
  expect(start({ PROBE_PROXY_KEY_FILE: "" })).toThrow("missing");
  expect(start({ PROBE_PROXY_UPSTREAM_KEY_FILE: env.PROBE_PROXY_KEY_FILE! })).toThrow("differ");
  expect(start({ PROBE_PROXY_ALLOWLIST_FILE: file("agents", JSON.stringify([LIST[1]])) })).toThrow("no ninerouter/combo");
  expect(start({ PROBE_PROXY_ALLOWLIST_FILE: file("broken", "{") })).toThrow("PROBE_PROXY_ALLOWLIST_FILE");
});
