import { generateKeyPairSync, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { BridgeBook, type BridgePorts, type BridgeRequest, runBridge } from "../../bridge/bridge.mts";
import { readRequests } from "../../collector/approvals.mts";
import { nodWorkerSettings, runNodWorker } from "../../ops/approval-nod-worker.mts";
import { mausInbox, mausWorkerSettings, runMausWorker } from "../../ops/approval-openmausbot-worker.mts";
import { GET as inboxRead } from "@/app/api/approval-inbox/[surface]/route";
import { POST as buttons } from "@/app/api/approval-buttons/[surface]/route";
import { POST as decide } from "@/app/api/approvals/[id]/route";
import { GET as bridgeRead } from "@/app/api/decisions/[id]/route";
import { decideApproval, getApprovals } from "@/server/approvals";
import { db } from "@/server/db";

// A machine caller has no session cookie.
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined }) }));

const origin = "https://desk.invalid", id = "notify-verification";
const hookUrl = "https://maus.invalid/hooks/wh_lab";
const pair = generateKeyPairSync("ed25519");
const readKeys = { nod: `nod-${randomUUID()}`, openmausbot: `maus-${randomUUID()}` };
const hookKey = `hook-${randomUUID()}`, decisionsKey = randomUUID();
const settings: Record<string, string> = {
  LIVEOS_DATA_MODE: "live", LIVEOS_DB_PATH: ":memory:", LIVEOS_ORIGIN: origin, LIVEOS_PASSWORD: randomUUID(),
  LIVEOS_SIGNING_KEY: pair.privateKey.export({ type: "pkcs8", format: "der" }).toString("base64"),
  APPROVALS_URL: "https://fixture.invalid/approvals", APPROVALS_READ_KEY: randomUUID(), LIVEOS_DECISIONS_KEY: decisionsKey,
  LIVEOS_APPROVABLE_TOOLS: "lookup__read=read", LIVEOS_INBOX_NOD: readKeys.nod, LIVEOS_INBOX_OPENMAUSBOT: readKeys.openmausbot,
};
const opened: DatabaseSync[] = [];
const store = () => { const d = new DatabaseSync(":memory:"); opened.push(d); return d; };

/** The post webhook of OpenMausBot af69f0e (server/webhooks.ts, dispatch): 202, one message per key, no run. */
function mausFixture() {
  const seen = new Set<string>(), shown: string[] = [];
  const state = { shown, loseAnswer: false, receipt: {} as object, auth: [] as (string | null)[] };
  return { state, async take(init: RequestInit) {
    const headers = new Headers(init.headers);
    state.auth.push(headers.get("authorization"));
    if (headers.get("authorization") !== `Bearer ${hookKey}`) return Response.json({}, { status: 401 });
    const key = headers.get("idempotency-key")!;
    const duplicate = seen.has(key);
    if (!duplicate) { seen.add(key); shown.push((JSON.parse(String(init.body)) as { text: string }).text); }
    if (state.loseAnswer) throw Error("connection lost");
    return Response.json({ accepted: true, deliveryId: key, duplicate, ...(duplicate && { runId: "post" }), ...state.receipt }, { status: 202 });
  } };
}
function lab() {
  const maus = mausFixture(), nodSent: string[] = [];
  const source = { online: true };
  const request = { type: "approval_request", id: "verification", ts: new Date().toISOString(), approval: { agent: "Reader",
    tool: "lookup__read", access: "read", reason: "Проверка", task: { id: "512", title: "Преглед на отчета" } } };
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    if (url === settings.APPROVALS_URL) return source.online
      ? Response.json({ version: 1, generatedAt: new Date().toISOString(), requests: readRequests([request]) }) : Response.json({}, { status: 503 });
    if (url === hookUrl) return maus.take(init);
    const surface = new URL(url).pathname.split("/").at(-1)!;
    return inboxRead(new Request(url, init), { params: Promise.resolve({ surface }) });
  });
  const nodDb = store(), mausDb = store();
  const runNod = () => runNodWorker(nodDb, { origin, owner: "kostadin", readKey: readKeys.nod, botId: randomUUID(),
    gateway: { url: "https://archestra.invalid/v1/mcp/x", key: randomUUID() } }, async (t) => { nodSent.push(t); });
  const runMaus = () => runMausWorker(mausDb, { origin, owner: "kostadin", readKey: readKeys.openmausbot, hook: { url: hookUrl, key: hookKey } });
  const sync = async () => { vi.setSystemTime(Date.now() + 21_000); await runNod(); await runMaus(); };
  let grants = 0;
  const book = new BridgeBook(":memory:");
  const ports: BridgePorts = { requests: async () => readRequests([request]) as unknown as BridgeRequest[],
    decision: async () => (await bridgeRead(new Request(`${origin}/api/decisions/${id}`, { headers: { Authorization: `Bearer ${decisionsKey}` } }),
      { params: Promise.resolve({ id }) })).json(),
    resolveAgent: async () => "agent", resolveTool: async () => "tool", hasTool: async () => grants > 0,
    assign: async () => { grants++; }, remove: async () => {}, log: () => {} };
  const bridge = () => runBridge({ issuer: origin, publicKey: pair.publicKey.export({ type: "spki", format: "der" }).toString("base64"),
    allowlist: new Set(["lookup__read=read"]), grantMs: 60_000 }, ports, book);
  return { maus: maus.state, nodSent, source, sync, runMaus, bridge, grants: () => grants,
    digest: async () => (await getApprovals()).items[0]!.digest, status: async () => (await getApprovals()).items[0]?.status,
    receipts: () => (db().prepare("SELECT count(*) AS n FROM approval_decisions").get() as { n: number }).n };
}
beforeEach(() => {
  vi.useFakeTimers({ now: Date.parse("2026-12-25T11:00:00Z"), toFake: ["Date"] });
  vi.spyOn(console, "error").mockImplementation(() => {});
  for (const [k, v] of Object.entries(settings)) vi.stubEnv(k, v);
  for (const k of ["__liveosDesk", "__liveosStore", "__liveosDb"]) vi.stubGlobal(k, undefined);
});
afterEach(() => {
  db().close(); for (const d of opened.splice(0)) d.close();
  vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllEnvs(); vi.unstubAllGlobals();
});

it("one card per bot; one approval, one grant across 20 bridge runs, then both cards close", async () => {
  const x = lab();
  await x.sync(); await x.sync();
  expect(x.nodSent).toHaveLength(1); expect(x.maus.shown).toHaveLength(1);
  expect(x.maus.shown[0]).toContain(`${origin}/inbox/openmausbot?request=${id}`);
  expect(x.nodSent[0]).toContain(`${origin}/inbox/nod?request=${id}`);
  // A card carries an address and a deadline: nothing that signs, decides or describes the request.
  const digest = await x.digest();
  for (const text of [...x.nodSent, ...x.maus.shown]) for (const hidden of [digest, "lookup__read", ...Object.values(readKeys), hookKey]) expect(text).not.toContain(hidden);
  expect(x.receipts()).toBe(0);
  const answers = await Promise.all([decideApproval(id, "approve", digest), decideApproval(id, "approve", digest), decideApproval(id, "deny", digest)]);
  expect(answers.filter((a) => a === "written")).toHaveLength(1);
  expect(x.receipts()).toBe(1);
  await Promise.all(Array.from({ length: 20 }, x.bridge));
  expect(x.grants()).toBe(1);
  await x.sync(); await x.sync();
  expect(x.nodSent).toHaveLength(2); expect(x.maus.shown).toHaveLength(2);
  expect(x.maus.shown[1]).toContain("вече не чака");
});

it("a refusal is written once, grants nothing and closes both cards", async () => {
  const x = lab(); await x.sync();
  const digest = await x.digest();
  expect(await decideApproval(id, "deny", digest)).toBe("written");
  expect(await decideApproval(id, "approve", digest)).not.toBe("written");
  expect(x.receipts()).toBe(1);
  await x.bridge(); await x.bridge();
  expect(x.grants()).toBe(0);
  await x.sync();
  expect(x.nodSent).toHaveLength(2); expect(x.maus.shown).toHaveLength(2);
});

it("an expired request closes both cards and can no longer be approved", async () => {
  const x = lab(); await x.sync();
  const digest = await x.digest();
  vi.setSystemTime(Date.now() + 86_400_000);
  await x.sync();
  expect(x.maus.shown).toHaveLength(2); expect(x.nodSent).toHaveLength(2);
  expect(await decideApproval(id, "approve", digest)).not.toBe("written");
  await x.bridge();
  expect(x.receipts()).toBe(0); expect(x.grants()).toBe(0);
});

it("the worker's keys cannot decide, and one surface cannot read for the other", async () => {
  const x = lab(); await x.sync();
  const body = JSON.stringify({ decision: "approve", digest: await x.digest() });
  for (const key of [readKeys.nod, readKeys.openmausbot, hookKey]) {
    const machine = { Authorization: `Bearer ${key}`, "Content-Type": "application/json", "Content-Length": String(body.length) };
    expect((await decide(new Request(`${origin}/api/approvals/${id}`, { method: "POST", headers: { ...machine, Origin: origin }, body }), { params: Promise.resolve({ id }) })).status).toBe(401);
    expect((await buttons(new Request(`${origin}/api/approval-buttons/nod`, { method: "POST", headers: machine, body }), { params: Promise.resolve({ surface: "nod" }) })).status).toBe(401);
  }
  const crossed = await inboxRead(new Request(`${origin}/api/approval-inbox/nod`, { headers: { Authorization: `Bearer ${readKeys.openmausbot}` } }), { params: Promise.resolve({ surface: "nod" }) });
  expect(crossed.status).toBe(401);
  expect(await x.status()).toBe("pending");
});

it("a silent source closes no card", async () => {
  const x = lab(); await x.sync();
  x.source.online = false;
  vi.setSystemTime(Date.now() + 10 * 60_000);
  await expect(x.runMaus()).rejects.toThrow("No confirmed pending list");
  expect(x.maus.shown).toHaveLength(1);
});

it("a lost answer repeats the same delivery, so OpenMausBot shows the card once", async () => {
  const x = lab();
  x.maus.loseAnswer = true;
  await expect(x.runMaus()).rejects.toThrow();
  x.maus.loseAnswer = false;
  await x.runMaus(); await x.runMaus();
  expect(x.maus.shown).toHaveLength(1);
});

it("a card that closed and waits again is shown again", async () => {
  const x = lab();
  const inbox = mausInbox(store(), { origin, owner: "kostadin", readKey: readKeys.openmausbot, hook: { url: hookUrl, key: hookKey } });
  const card = { text: "Заявка", url: `${origin}/inbox/openmausbot?request=${id}`, expiresAt: "2026-12-26T11:00:00.000Z" };
  await inbox.upsert(id, card); await inbox.retire(id); await inbox.upsert(id, card);
  expect(x.maus.shown).toHaveLength(3);
  expect(await inbox.delivered()).toEqual([id]);
});

for (const [why, receipt] of [["a room", { threadId: "room-1" }], ["a run", { runId: randomUUID() }], ["an ignored event", { ignored: true }],
  ["another delivery", { deliveryId: "other" }]] as const) it(`OpenMausBot: ${why} is not a private delivery`, async () => {
  const x = lab(); x.maus.receipt = receipt;
  await expect(x.runMaus()).rejects.toThrow();
  await expect(x.runMaus()).rejects.toThrow();
  expect(x.maus.shown).toHaveLength(1);
});

it("OpenMausBot: refuses a secret in the address, public HTTP and shared or short keys", () => {
  const make = (hook: { url: string; key: string }) => () => mausInbox(store(), { origin, owner: "kostadin", readKey: readKeys.openmausbot, hook });
  for (const url of [`${hookUrl}/whsec_x`, "http://maus.example/hooks/wh_lab", "https://maus.invalid/api/bots", `${hookUrl}?a=1`]) expect(make({ url, key: hookKey })).toThrow();
  expect(make({ url: hookUrl, key: readKeys.openmausbot })).toThrow();
  expect(make({ url: hookUrl, key: "short" })).toThrow();
  expect(make({ url: hookUrl, key: hookKey })).not.toThrow();
});

it("ships one isolated unit per surface, complete with its example settings and without the bridge's keys", () => {
  const ops = (file: string) => readFileSync(new URL(`../../ops/${file}`, import.meta.url), "utf8");
  for (const [surface, parse, fill] of [["nod", nodWorkerSettings, { APPROVAL_NOD_BOT_ID: randomUUID() }],
    ["openmausbot", mausWorkerSettings, { APPROVAL_OPENMAUSBOT_HOOK_URL: hookUrl }]] as const) {
    const unit = ops("live-os-approval@.service").replaceAll("%i", surface).replaceAll("%S", "/var/lib");
    expect(unit).toContain(`ExecStart=/usr/bin/node /opt/live-os/ops/approval-${surface}-worker.mts`);
    expect(unit).not.toMatch(/live-os-bridge|decisions-key|archestra-key/);
    expect(ops("live-os-approval.sysusers.conf")).toMatch(new RegExp(`^u live-os-approval-${surface} `, "m"));
    const env: Record<string, string> = Object.fromEntries(ops(`approval-${surface}.example.env`).split("\n").filter((l) => /^APPROVAL_/.test(l)).map((l) => l.split("=") as [string, string]));
    for (const [, name, value] of unit.matchAll(/(APPROVAL_\w+)=(\S+)/g)) env[name!] = value!;
    const read = (path: string) => { expect(unit).toContain(`LoadCredential=${path.replace("%d/", "")}:/etc/live-os-approval-${surface}/`); return path; };
    expect(() => parse(env, read)).toThrow();
    expect(parse({ ...env, ...fill }, read)).toMatchObject({ store: `/var/lib/live-os-approval-${surface}/cards.db`, cfg: { owner: "kostadin", origin: "https://live.kokimoto.net" } });
  }
});

it("one unreadable row is quarantined and counted, the inbox still answers", async () => {
  const request = { type: "approval_request", id: "verification", ts: new Date().toISOString(), approval: { agent: "Reader",
    tool: "lookup__read", access: "read", reason: "Проверка", task: { id: "512", title: "Преглед на отчета" } } };
  vi.stubGlobal("fetch", async (url: string) => {
    if (url === settings.APPROVALS_URL) return Response.json({ version: 1, generatedAt: new Date().toISOString(),
      requests: [...readRequests([request]), { id: "notify-broken" }] });
    return Response.json({}, { status: 503 });
  });
  const res = await inboxRead(new Request(`${origin}/api/approval-inbox/nod`,
    { headers: { Authorization: `Bearer ${readKeys.nod}` } }), { params: Promise.resolve({ surface: "nod" }) });
  expect(res.status).toBe(200);
  const body = await res.json() as { pending: { id: string }[]; rejected: number; complete: boolean };
  expect(body.pending.map((p) => p.id)).toEqual([id]);
  expect(body.rejected).toBe(1);
  expect(body.complete).toBe(false);
});
