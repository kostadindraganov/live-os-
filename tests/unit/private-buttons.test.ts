import { generateKeyPairSync, randomUUID } from "node:crypto";
import { afterEach, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { nativeApprovalClient, type NativeChat } from "../../ops/native-approval-client.mts";
import { readRequests } from "../../collector/approvals.mts";
import { BridgeBook, type BridgePorts, type BridgeRequest, runBridge } from "../../bridge/bridge.mts";
import { privateButtons, type Click, type PrivateTransport } from "../../ops/private-buttons.mts";
import type { ButtonCard, ButtonSurface } from "@/lib/approval-buttons";
import { GET as bridgeRead } from "@/app/api/decisions/[id]/route";
import { POST } from "@/app/api/approval-buttons/[surface]/route";
import { transport } from "@/server/approval-buttons";
import { approvalBook, decideApproval, getApprovals } from "@/server/approvals";
import { sessions } from "@/server/auth";
import { getVisitFeed } from "@/server/data";
import { db } from "@/server/db";

const keys = () => {
  const pair = generateKeyPairSync("ed25519");
  return { key: pair.privateKey, pub: pair.publicKey.export({ type: "spki", format: "der" }).toString("base64") };
};
const decision = keys();
const origin = "https://desk.invalid";
const task = { id: "512", title: "Преглед на отчета" };
const stamp = () => new Date().toISOString();
const actor = "owner";
const id = "notify-verification";
const sensor = { nod: keys(), openmausbot: keys() };
const settings: Record<string, string> = {
  LIVEOS_DATA_MODE: "live", LIVEOS_DB_PATH: ":memory:", LIVEOS_ORIGIN: origin, LIVEOS_PASSWORD: randomUUID(),
  LIVEOS_SIGNING_KEY: decision.key.export({ type: "pkcs8", format: "der" }).toString("base64"),
  APPROVALS_URL: "https://fixture.invalid/approvals", APPROVALS_READ_KEY: randomUUID(), LIVEOS_DECISIONS_KEY: randomUUID(),
  NOTIFY_FEED_URL: "https://fixture.invalid/feed", NOTIFY_READ_KEY: randomUUID(), LIVEOS_APPROVABLE_TOOLS: "lookup__read=read",
};
function readForBridge() {
  return bridgeRead(new Request(`${origin}/api/decisions/${id}`, { headers: { Authorization: `Bearer ${settings.LIVEOS_DECISIONS_KEY}` } }),
    { params: Promise.resolve({ id }) });
}
function lab() {
  vi.useFakeTimers({ now: Date.parse("2026-12-25T11:00:00Z") });
  vi.spyOn(console, "error").mockImplementation(() => {});
  for (const [k,v] of Object.entries(settings)) vi.stubEnv(k,v);
  for (const k of ["__liveosDesk", "__liveosStore", "__liveosDb"]) vi.stubGlobal(k, undefined);
  const session = sessions().create();
  const source = { request: { type: "approval_request", id: "verification", ts: stamp(), approval: { task, agent: "Reader",
    tool: "lookup__read", access: "read", reason: "Проверка", expiresAt: new Date(Date.now() + 30 * 3600000).toISOString() } },
    visible: true, active: true, complete: true, online: true, ownerActive: true, cancelBeforeSigning: false };
  const requests = () => readRequests(source.visible ? [source.request] : []);
  const replies: string[] = [];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    if (url === settings.APPROVALS_URL) {
      if (!source.ownerActive) sessions().destroy(session);
      if (source.cancelBeforeSigning) {
        source.active=false; vi.setSystemTime(Date.now()+1000); await getVisitFeed(true);
      }
      return source.online ? Response.json({ version: 1, generatedAt: stamp(), requests: requests() }) : Response.json({}, { status: 503 });
    }
    if (url === settings.NOTIFY_FEED_URL) return Response.json({ version: 1, generatedAt: stamp(), items: [], work: {
      origin: "board", generatedAt: stamp(), partial: !source.complete, tasks: [{ ...task, status: source.active ? "blocked" : "cancelled", lastActivityAt: stamp() }] } });
    const surface = new URL(url).pathname.split("/").at(-1)!;
    const req = new Request(url,init); req.headers.set("content-length", String(Buffer.byteLength(String(init.body))));
    const response = await POST(req,{ params: Promise.resolve({ surface }) });
    const text = await response.text(); replies.push(text);
    return new Response(text, { status: response.status });
  });
  function client(surface: ButtonSurface) {
    const chat = `dm-${surface}`;
    const prefix = `LIVEOS_BUTTON_${surface.toUpperCase()}`;
    vi.stubEnv(`${prefix}_OWNER`, actor);vi.stubEnv(`${prefix}_CHAT`,chat);vi.stubEnv(`${prefix}_PUBLIC`,sensor[surface].pub);
    const cards = new Map<string, ButtonCard>(); const deferred = new Set<string>();
    const sink: PrivateTransport = { owner: actor, chat, private: true, surface,
      delivered: async () => [...cards.values()].map((c) => ({ id: c.id, revision: c.revision, version: c.version, expiresAt: c.expiresAt, message: `card-${c.id}`, deferred: deferred.has(c.id) })),
      upsert: async (c) => { cards.set(c.id,c); deferred.delete(c.id); },
      retire: async (i, why) => { if (why === "later") deferred.add(i); else cards.delete(i); },
    };
    const config = { origin, actor, chat, surface, key: sensor[surface].key };
    const service = privateButtons(config,sink);
    const link = () => sessions().linkButtons(session, surface, transport(surface)!.binding);
    link();
    const event = (action: string): Click => ({ kind: "private_button", surface, actor, chat, private: true, at: Date.now(),
      event: randomUUID(), message: `card-${id}`, data: cards.get(id)!.buttons.find((b) => b.label === action)!.data });
    return { ...service, link, cards, deferred, event, config, sink };
  }
  const nod = client("nod"), maus = client("openmausbot");
  return { nod, maus, session, source, replies, requests };
}
afterEach(() => { db().close(); vi.useRealTimers();vi.restoreAllMocks();vi.unstubAllEnvs();vi.unstubAllGlobals(); });

for (const from of ["nod", "maus"] as const) it(`${from}: native decision, same Notify ID, one signed grant across 20 bridge runs, then revoke`, async () => {
  const x = lab(); const [one,other] = from === "nod" ? [x.nod,x.maus] : [x.maus,x.nod];
  await one.sync(); await other.sync();
  const item = (await getApprovals()).items[0]!;
  expect(item.id).toBe(id); expect(Date.parse(item.expiresAt) - Date.now()).toBe(86400000);
  expect(one.cards.get(id)?.text).toContain(task.title);
  const late = other.event("Откажи");
  expect(await one.click(one.event("Разреши"))).toBe("written");
  expect(await other.click(late)).toBe("refresh");
  expect(other.cards.size + one.cards.size).toBe(0);
  expect((await getApprovals()).items[0]?.status).toBe("approved");
  expect(x.replies.join(" ")).not.toMatch(/"(?:digest|token|binding|secret|session)"/);
  const book = new BridgeBook(":memory:"); let grants=0;let revokes=0;
  const ports: BridgePorts = { requests: async () => x.requests() as unknown as BridgeRequest[],
    decision: async () => (await readForBridge()).json(), resolveAgent: async () => "agent", resolveTool: async () => "tool",
    hasTool: async () => grants > revokes, assign: async () => { grants++; }, remove: async () => { revokes++; }, log: () => {} };
  const config = { issuer: origin, publicKey: decision.pub, allowlist: new Set(["lookup__read=read"]), grantMs: 60000 };
  await Promise.all(Array.from({ length: 20 }, () => runBridge(config, ports, book)));
  expect(grants).toBe(1); expect(book.state(id)).toBe("granted");
  await runBridge(config, ports, book, Date.now()+60001);
  expect(revokes).toBe(1); expect(book.state(id)).toBe("revoked");
});

it("Later is local; an explicit refusal retires every pending action, never the history", async () => {
  const { nod, maus } = lab();await nod.sync();await maus.sync();
  expect(await nod.click(nod.event("По-късно"))).toBe("later");await nod.sync();
  expect(nod.deferred.has(id)).toBe(true);expect(maus.deferred.size).toBe(0);
  expect(approvalBook()?.answer(id)?.status).toBe("pending");
  expect(await maus.click(maus.event("Откажи"))).toBe("written");await nod.sync();
  expect(nod.cards.size).toBe(0);expect(approvalBook()?.answer(id)?.status).toBe("denied");
});
it("native clients: local Later survives restart, Deny writes once across clients and never grants", async () => {
  const { nod, maus, requests } = lab();
  const dir = mkdtempSync(join(tmpdir(), "private-later-"));
  // Only the authenticated SDK boundary is a fixture. Use the real local journal, signer, route and bridge.
  function host(client: typeof nod): NativeChat {
    return { surface: client.config.surface, owner: actor, chat: client.config.chat, private: true,
      async render(card) { await client.sink.upsert(card); return `card-${card.id}`; },
      disable: client.sink.retire };
  }
  const local = join(dir, "nod.db");
  let n = nativeApprovalClient(nod.config, host(nod), local);
  const m = nativeApprovalClient(maus.config, host(maus), ":memory:");
  try {
    await n.sync(); await m.sync();
    const old = nod.event("Разреши"), denial = maus.event("Откажи");
    expect(await n.onVerifiedButton({ ...old, message: "not-the-original" })).toBe("ignored");
    expect(await n.onVerifiedButton(nod.event("По-късно"))).toBe("later");
    n.close(); n = nativeApprovalClient(nod.config, host(nod), local);
    await n.sync(); await m.sync();
    expect(await n.onVerifiedButton(old)).toBe("ignored");
    expect(nod.deferred.has(id)).toBe(true);
    expect(maus.cards.has(id)).toBe(true);
    const count = () => db().prepare("SELECT count(*) AS n FROM approval_decisions WHERE request_id=?").get(id)?.n;
    expect(count()).toBe(0);
    expect(await Promise.all([m.onVerifiedButton(denial), m.onVerifiedButton(denial)])).toEqual(["written", "ignored"]);
    await n.sync(); await m.sync();
    expect(nod.cards.size + maus.cards.size).toBe(0);
    expect(count()).toBe(1);
    expect(approvalBook()!.answer(id)?.status).toBe("denied");
    const assign = vi.fn(async () => {});
    const ports: BridgePorts = { requests: async () => requests() as unknown as BridgeRequest[],
      decision: async () => (await readForBridge()).json(), resolveAgent: async () => "agent", resolveTool: async () => "tool",
      hasTool: async () => false, assign, remove: async () => {}, log: () => {} };
    const config = { issuer: origin, publicKey: decision.pub, allowlist: new Set(["lookup__read=read"]), grantMs: 60000 };
    expect(await runBridge(config, ports, new BridgeBook(":memory:"))).toMatchObject({ granted: 0, refused: 1 });
    expect(assign).not.toHaveBeenCalled();
  } finally { n.close(); m.close(); rmSync(dir, { recursive: true, force: true }); }
});
it("a near-simultaneous browser decision and both native clients produce exactly one receipt", async () => {
  const { nod, maus } = lab();await nod.sync();await maus.sync();
  const digest = (await getApprovals()).items[0]!.digest;
  const results = await Promise.all([nod.click(nod.event("Разреши")), maus.click(maus.event("Откажи")), decideApproval(id,"deny",digest)]);
  expect(results.filter((v) => v === "written")).toHaveLength(1);
  expect(db().prepare("SELECT count(*) AS n FROM approval_decisions").get()?.n).toBe(1);
  await nod.sync();await maus.sync();expect(nod.cards.size + maus.cards.size).toBe(0);
});
it("only verified native input, the linked private actor and the corresponding message are actionable", async () => {
  const { nod, maus, session } = lab(); await nod.sync();await maus.sync();
  const e = nod.event("Разреши");
  for(const changes of [{actor:"other"},{chat:"another"},{private:false},{kind:"text"},{data:"Да"},{message:"other"},{at:e.at-31_000}]) {
    expect(await nod.click({ ...e, ...changes } as Click)).toBe("ignored");
  }
  expect(await maus.click(e)).toBe("ignored");
  await expect(privateButtons({ ...nod.config, key: sensor.openmausbot.key },nod.sink).sync()).rejects.toThrow();
  sessions().unlinkButtons("nod");nod.link();expect(await nod.click(e)).toBe("refresh");
  sessions().destroy(session);expect(await nod.sync()).toBe(false);expect(nod.cards.size).toBe(0);
  expect(approvalBook()!.answer(id)?.status).toBe("pending");
});
for (const mode of ["ownerActive","visible","complete","active","online"] as const) it(`rechecks ${mode} before signing`, async () => {
  const { nod,source }=lab();await nod.sync();source[mode]=false;
  vi.setSystemTime(Date.now()+500);
  const click = nod.click(nod.event("Разреши"));
  if (mode === "online") await expect(click).rejects.toThrow();else expect(await click).toBe("refresh");
  expect(approvalBook()!.answer(id)?.status).toBe("pending");
});
for(const reason of ["Иска админ права", "Пароли и ключове", "Плащане", "Изтриване"]) it(`no grant: ${reason}`, async () => {
  const { nod,source } = lab();source.request.approval.reason = reason;await nod.sync();
  expect(nod.cards.get(id)?.buttons.map((b) => b.label)).toEqual(["Откажи", "По-късно"]);
});
it("a changed request, expired grant or ended session cannot inherit a former button", async () => {
  const {nod,source}=lab();await nod.sync();const click=nod.event("Разреши");
  source.request.approval.reason = "Друга причина";vi.setSystemTime(Date.now()+1000);
  expect(await nod.click(click)).toBe("refresh");expect(approvalBook()!.answer(id)?.status).toBe("pending");
  vi.setSystemTime(Date.now()+86400000);expect(await nod.sync()).toBe(false);expect(nod.cards.size).toBe(0);
});
it("withholds the signed grant if the task ends before a bridge read", async () => {
  const {nod,source}=lab(); await nod.sync();
  expect(await nod.click(nod.event("Разреши"))).toBe("written");
  source.active=false;vi.setSystemTime(Date.now()+1000);
  const response=await readForBridge();expect(response.status).toBe(503);
  expect(await response.json()).not.toHaveProperty("token");
});
it("persists native messages, avoids duplicates on restart and disables the original after a decision elsewhere", async () => {
  const {nod,maus}=lab(); const dir=mkdtempSync(join(tmpdir(),"native-copies-"));
  const file=join(dir,"cards.db");
  const render=vi.fn(async () => "only-card"), disable=vi.fn(async () => {});
  const sdk: NativeChat={ surface:"nod", owner:actor, private:true, chat:nod.config.chat, render, disable };
  try {
    const first=nativeApprovalClient(nod.config,sdk,file);await first.sync();first.close();
    const second=nativeApprovalClient(nod.config,sdk,file);await second.sync();expect(render).toHaveBeenCalledTimes(1);
    await maus.sync();await maus.click(maus.event("Откажи"));await second.sync();await second.sync();
    expect(disable).toHaveBeenCalledTimes(1);expect(disable).toHaveBeenCalledWith(id,"finished","only-card");second.close();
  } finally { rmSync(dir,{recursive:true,force:true}); }
});
it("a board change cannot undo Later or block refusal", async () => {
  const {nod,maus,source}=lab();await nod.sync();await maus.sync();const deny=maus.event("Откажи");
  await nod.click(nod.event("По-късно"));source.complete=false;vi.setSystemTime(Date.now()+21000);await nod.sync();
  expect(nod.deferred.has(id)).toBe(true);expect(await maus.click(deny)).toBe("written");
});
it("refuses a wire digest that the bridge would normalize differently", async () => {
  const {nod,source}=lab();source.request.approval.reason+=" ";await nod.sync();
  expect(nod.cards.get(id)?.buttons.map((b)=>b.label)).not.toContain("Разреши");
});
it("checks the latest available task even when it changes during the final Notify refresh", async () => {
  const {nod,source}=lab();await nod.sync();source.cancelBeforeSigning=true;
  expect(await nod.click(nod.event("Разреши"))).toBe("refresh");
  expect(approvalBook()!.answer(id)?.status).toBe("pending");
});
it("the bridge returns the original pending snapshot, never a concurrent unvalidated grant",async () => {
  const {nod}=lab();await nod.sync();const book=approvalBook()!;
  const read=vi.spyOn(book,"answer"); const response=await readForBridge();
  expect(read).toHaveBeenCalledTimes(1);expect(await response.json()).toEqual({status:"pending",token:null});
});
it("an interrupted render is retired by Notify ID after restart even on a partial inbox", async () => {
  const {nod,maus,source}=lab(); const dir=mkdtempSync(join(tmpdir(),"native-journal-"));
  const file=join(dir,"cards.db"),disable=vi.fn(async () => {});
  const sdk: NativeChat={ surface:"nod",owner:actor,private:true,chat:nod.config.chat,
    render:async () => { throw Error("interrupted"); },disable };
  try {
    const a=nativeApprovalClient(nod.config,sdk,file);await expect(a.sync()).rejects.toThrow();a.close();
    await maus.sync();await maus.click(maus.event("Откажи"));source.request.approval.reason="";vi.setSystemTime(Date.now()+21000);
    const b=nativeApprovalClient(nod.config,sdk,file);await b.sync();b.close();
    expect(disable).toHaveBeenCalledWith(id,"finished",undefined);
  } finally { rmSync(dir,{recursive:true,force:true}); }
});
