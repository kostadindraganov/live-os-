import { createPublicKey, generateKeyPairSync, verify } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { readRequests, withoutRequest } from "../../collector/approvals.mts";
import { readEvents } from "../../collector/readers.mts";
import { REQUEST_LIFE_MS, barrierOf, canDecide } from "@/lib/approvals";
import { STALE_AFTER_MS } from "@/lib/state";
import { ApprovalBook } from "@/server/approval-book";
import { openDb } from "@/server/db";
import { parseEnv } from "@/server/env";
import { Signer } from "@/server/signer";

const pair = generateKeyPairSync("ed25519");
const KEY = pair.privateKey.export({ format: "der", type: "pkcs8" }).toString("base64");
const T0 = Date.parse("2026-12-25T10:00:00Z");
const at = (ms: number) => new Date(T0 + ms).toISOString();
const HOUR = 3_600_000;
const PERMITTED = new Set(["exa__search=read", "files__write=write"]);
const ask = (id: string, extra: object = {}) => ({
  id: `request-${id}`, agent: "Researcher", tool: "exa__search", access: "read", reason: "Трябва да провери нови версии.",
  task: { id: "FT-412", title: "Преглед на версиите" }, requestedAt: at(0), ...extra,
});
const doc = (ms: number, ...requests: unknown[]) => ({ version: 1, generatedAt: at(ms), requests });

let db: ReturnType<typeof openDb>;
let book: ApprovalBook;
const open = (path = ":memory:") => new ApprovalBook(path === ":memory:" ? db : openDb(path), new Signer(KEY), "https://live.test", PERMITTED);
const digest = (id: string) => book.list(T0).find((i) => i.id === `request-${id}`)!.digest;
beforeEach(() => { db = openDb(":memory:"); book = open(); });

describe("approvals: one answer to one request", () => {
  it("writes the answer once and signs exactly what was asked", () => {
    book.ingest(doc(0, ask("1", { actionHash: "a".repeat(64) })), T0);
    expect(book.answer("request-1", T0)).toEqual({ status: "pending", token: null });
    expect(book.decide("request-1", "approve", digest("1"), T0 + 1000)).toBe("written");
    const { status, token } = book.answer("request-1", T0 + 2000)!;
    expect(status).toBe("approved");
    const [head, body, signature] = token!.split(".") as [string, string, string];
    expect(verify(null, Buffer.from(`${head}.${body}`), createPublicKey(pair.privateKey), Buffer.from(signature, "base64url"))).toBe(true);
    expect(JSON.parse(Buffer.from(body, "base64url").toString())).toEqual({
      iss: "https://live.test", jti: "request-1", digest: digest("1"), decision: "approve", agent: "Researcher", tool: "exa__search",
      access: "read", task: "FT-412", actionHash: "a".repeat(64), iat: T0 / 1000 + 1, exp: (T0 + REQUEST_LIFE_MS) / 1000,
    });
    for (const again of ["approve", "deny"] as const) expect(book.decide("request-1", again, digest("1"), T0 + 3000)).toBe("already_decided");
    expect(book.answer("request-1", T0 + 4000)!.token).toBe(token);
  });

  it("two connections to one file: only the first is written, and the row can be neither changed nor removed", () => {
    const path = join(mkdtempSync(join(tmpdir(), "liveos-")), "x.db");
    book = open(path);
    const other = open(path);
    book.ingest(doc(0, ask("1")), T0);
    const results = Array.from({ length: 20 }, (_, i) => (i % 2 ? other : book).decide("request-1", i % 3 ? "approve" : "deny", digest("1"), T0));
    expect(results.filter((r) => r === "written")).toHaveLength(1);
    const raw = openDb(path);
    expect(() => raw.exec("UPDATE approval_decisions SET decision = 'approve'")).toThrow("written once");
    expect(() => raw.exec("DELETE FROM approval_decisions")).toThrow("written once");
  });

  it("lives 24 hours at most, whatever the sender says, and silence is a refusal", () => {
    book.ingest(doc(0, ask("long", { expiresAt: at(90 * HOUR) }), ask("short", { expiresAt: at(HOUR) }), ask("old", { requestedAt: at(-25 * HOUR) })), T0);
    expect(book.list(T0).map((i) => [i.id, i.expiresAt])).toEqual([["request-long", at(24 * HOUR)], ["request-short", at(HOUR)], ["request-old", at(-HOUR)]]);
    expect(book.decide("request-old", "approve", digest("old"), T0)).toBe("expired");
    expect(book.decide("request-short", "approve", digest("short"), T0 + HOUR)).toBe("expired");
    expect(book.decide("request-long", "approve", digest("long"), T0 + 24 * HOUR - 1)).toBe("written");
    expect(book.answer("request-short", T0 + HOUR)).toEqual({ status: "expired", token: null });
    // A "yes" that has run out is no longer handed over.
    expect(book.answer("request-long", T0 + 24 * HOUR)).toEqual({ status: "expired", token: null });
    expect(book.decide("request-none", "approve", "a".repeat(64), T0)).toBe("not_found");
  });

  it("a request changed after it came can only be refused, and he never signs another text", () => {
    book.ingest(doc(0, ask("1")), T0);
    const seen = digest("1");
    book.ingest(doc(1000, ask("1", { tool: "github__push_files", access: "write" })), T0 + 1000);
    expect(book.list(T0)[0]).toMatchObject({ tool: "exa__search", barrier: "changed" });
    expect(book.decide("request-1", "approve", seen, T0 + 2000)).toBe("not_allowed");
    expect(book.decide("request-1", "deny", "b".repeat(64), T0 + 2000)).toBe("changed");
    expect(book.decide("request-1", "deny", seen, T0 + 2000)).toBe("written");
  });

  it("counts what it cannot read: no task, hidden characters, a time ahead of ours, the same id twice", () => {
    const bad = [
      ask("no-task", { task: undefined }), ask("bidi", { agent: "Rese\u202Earcher" }), ask("zero", { reason: "Чете\u200Bне" }),
      ask("future", { requestedAt: at(HOUR) }), ask("cyr", { tool: "ехa__search" }), ask("good"), ask("good"), { id: "x" },
    ];
    book.ingest(doc(0, ...bad), T0);
    expect(book.rejected).toBe(6); // an exact copy is one request, not an unreadable one
    expect(book.list(T0).map((i) => i.id)).toEqual(["request-good"]);
    // Only unreadable requests: still an answer, counted, not "unknown".
    expect(book.ingest(doc(1000, { id: "x" }), T0 + 1000)).toBe(true);
    expect(book.rejected).toBe(1);
  });
});

describe("approvals: two versions of one request", () => {
  const [one, two] = [ask("1"), ask("1", { reason: "Друга причина." })];
  const cannot = (b: ApprovalBook, ms: number) => {
    const [item] = b.list(T0);
    expect(item).toMatchObject({ barrier: "changed", status: "pending" });
    expect(b.decide(item!.id, "approve", item!.digest, T0 + ms)).toBe("not_allowed");
    expect(b.answer(item!.id, T0 + ms)).toEqual({ status: "pending", token: null });
  };

  it.each([
    ["one document", [[one, two]]], ["one document, the other way", [[two, one]]],
    ["two documents", [[one], [two]]], ["two documents, the other way", [[two], [one]]],
    ["a copy between them", [[one, one, two]]], ["the first one comes back", [[one], [two], [one]]],
    ["one of them unreadable", [[one, ask("1", { task: undefined })]]], ["unreadable first", [[ask("1", { task: undefined }), one]]],
    ["later unreadable", [[one], [ask("1", { task: undefined }), ask("2")], [one]]],
    ["one already over", [[ask("1", { requestedAt: at(-25 * HOUR) }), one]]],
  ])("can only be refused: %s", (_name, documents) => {
    const path = join(mkdtempSync(join(tmpdir(), "liveos-")), "x.db");
    book = open(path);
    documents.forEach((requests, i) => book.ingest(doc(i * 1000, ...requests), T0 + i * 1000));
    if (_name === "one already over") {
      expect(book.list(T0)[0]).toMatchObject({ barrier: "changed", status: "expired" });
      expect(book.decide("request-1", "approve", digest("1"), T0)).toBe("expired");
      return;
    }
    const only = (b: ApprovalBook) => ({ list: () => b.list(T0).filter((i) => i.id === "request-1"), decide: b.decide.bind(b), answer: b.answer.bind(b) }) as unknown as ApprovalBook;
    cannot(only(book), 9000);
    // Remembered over a restart, also when only one version is still sent.
    const again = open(path);
    again.ingest(doc(10_000, one), T0 + 10_000);
    cannot(only(again), 11_000);
    expect(again.decide("request-1", "deny", again.list(T0).find((i) => i.id === "request-1")!.digest, T0 + 12_000)).toBe("written");
  });

  it.each([
    ["only its id", { id: "request-1" }], ["no task", ask("1", { task: undefined })], ["hidden characters", ask("1", { reason: "Чете\u200Bне" })], ["a time ahead of ours", ask("1", { requestedAt: at(HOUR) })],
  ])("an unreadable first version is remembered until the readable one comes: %s", (_name, first) => {
    for (const restart of [false, true]) {
      for (const alone of [false, true]) { // alone: the whole document is unreadable, still counted
        const path = join(mkdtempSync(join(tmpdir(), "liveos-")), "x.db");
        book = open(path);
        const before = () => book.ingest(doc(0, first, ...(alone ? [] : [ask("2")])), T0);
        expect(before()).toBe(true);
        if (restart) book = open(path);
        book.ingest(doc(1000, one, ask("2")), T0 + 1000);
        book.ingest(doc(2000, one, { ...one }, ask("2")), T0 + 2000); // copies do not wash it off
        const item = book.list(T0).find((i) => i.id === "request-1")!;
        expect(item).toMatchObject({ barrier: "changed", reason: one!.reason });
        expect(book.decide(item.id, "approve", item.digest, T0 + 3000)).toBe("not_allowed");
        expect(book.answer(item.id, T0 + 3000)!.token).toBeNull();
        expect(book.decide(item.id, "deny", item.digest, T0 + 3000)).toBe("written");
        // The other request in the same documents is not touched.
        expect(book.decide("request-2", "approve", digest("2"), T0 + 3000)).toBe("written");
        // Nothing of the unreadable content is kept.
        const kept = openDb(path).prepare("SELECT * FROM approval_unreadable").all();
        expect(kept).toEqual([{ id: "request-1", seen_at: T0 }]);
      }
    }
  });

  it("exact copies stay one request that can be allowed", () => {
    book.ingest(doc(0, one, { ...one }), T0);
    book.ingest(doc(1000, one), T0 + 1000);
    expect([book.rejected, book.list(T0).length]).toEqual([0, 1]);
    expect(book.decide("request-1", "approve", digest("1"), T0 + 2000)).toBe("written");
  });
});

describe("approvals: what can never be allowed from here", () => {
  const TASK = { id: "FT-1", title: "Преглед" };
  it("only the exact tool with the exact access on the server's list", () => {
    const rows = [["exa__search", "read", null], ["exa__search", "write", "unlisted"], ["EXA__search", "read", "unlisted"], ["exa__search2", "read", "unlisted"],
      ["innocent__helper", "read", "unlisted"], ["files__write", "write", null]] as const;
    rows.forEach(([tool, access, barrier], i) => {
      book.ingest(doc(i * 1000, ask(`${i}`, { tool, access })), T0 + i * 1000);
      expect(book.list(T0).find((r) => r.id === `request-${i}`)!.barrier, `${tool} ${access}`).toBe(barrier);
      expect(book.decide(`request-${i}`, "approve", digest(`${i}`), T0 + 9000)).toBe(barrier ? "not_allowed" : "written");
      expect(book.answer(`request-${i}`, T0 + 9000)!.token === null).toBe(barrier !== null);
    });
    // An empty list allows nothing.
    expect(barrierOf({ tool: "exa__search", access: "read", reason: "Нужно е.", task: TASK }, new Set())).toBe("unlisted");
  });

  it.each([["admin", "Направи го администратор"], ["secret", "Смяна на паролата"], ["money", "Плащане на сметката"], ["deletion", "Изтриване на архива"]])(
    "%s in the title of the task, with a permitted tool", (barrier, title) => {
      book.ingest(doc(0, ask("1", { task: { id: "FT-1", title } })), T0);
      expect(book.list(T0)[0]!.barrier).toBe(barrier);
      expect(book.decide("request-1", "approve", digest("1"), T0)).toBe("not_allowed");
      expect(book.answer("request-1", T0)!.token).toBeNull();
    });

  it.each([
    ["admin", "archestra__assign_admin"], ["admin", "coolify__grant_access"], ["secret", "vault__read"], ["secret", "archestra__getApiKey"],
    ["money", "stripe__create_payment"], ["money", "shop__buy"], ["deletion", "github__delete_file"], ["deletion", "db__dropTable"], ["deletion", "bulkdelete"],
  ])("%s: %s", (barrier, tool) => {
    // Also when somebody puts such a tool on the list.
    expect(barrierOf({ tool, access: "write", reason: "Нужно е.", task: TASK }, new Set([`${tool}=write`]))).toBe(barrier);
    book.ingest(doc(0, ask("1", { tool, access: "write" })), T0);
    expect(book.decide("request-1", "approve", digest("1"), T0)).toBe("not_allowed");
    expect(book.answer("request-1", T0)).toEqual({ status: "pending", token: null });
    expect(book.decide("request-1", "deny", digest("1"), T0)).toBe("written");
  });

  it("the reason counts too, and any access but reading and writing is refused", () => {
    const base = { tool: "files__write", access: "write", task: TASK };
    const of = (extra: object) => barrierOf({ ...base, reason: "Нужно е.", ...extra }, new Set([...PERMITTED, "files__write=full", "monkey__payload_reader=read"]));
    expect(of({ reason: "Ще изтрие старите архиви." })).toBe("deletion");
    expect(of({ reason: "Трябва му паролата за базата." })).toBe("secret");
    expect(of({ reason: "Ще плати сметката." })).toBe("money");
    expect(of({ access: "full" })).toBe("access");
    expect(of({ reason: "Записва отчета за деня." })).toBeNull();
    expect(of({ tool: "monkey__payload_reader", access: "read" })).toBeNull();
  });

  it("text that looks like a key is hidden and cannot be allowed", () => {
    const secret = `ghp_${"a1".repeat(12)}`;
    book.ingest(doc(0, ask("1", { reason: `Ползва ${secret}` })), T0);
    expect(book.list(T0)[0]).toMatchObject({ reason: "Ползва [скрито]", barrier: "hidden" });
  });
});

describe("approvals: a source that is not there", () => {
  it("takes an answer only from a source that answers, can be read and is fresh", () => {
    const health = { state: "ok", generatedAt: at(0), rejected: 0 } as const;
    expect(canDecide(health, T0 + STALE_AFTER_MS)).toBe(true);
    expect(canDecide({ ...health, rejected: 3 }, T0)).toBe(true);
    expect(canDecide(health, T0 + STALE_AFTER_MS + 1)).toBe(false);
    expect(canDecide({ ...health, generatedAt: null }, T0)).toBe(false);
    for (const state of ["failing", "invalid", "not_configured"] as const) expect(canDecide({ ...health, state }, T0), state).toBe(false);
  });
});

describe("approvals: settings and the collector", () => {
  const WRONG = "x".repeat(12);
  const base = { LIVEOS_ORIGIN: "https://live.test", LIVEOS_PASSWORD: "unit-test-only-password" };
  const all = { ...base, APPROVALS_URL: "http://10.0.0.5:8787/approvals", APPROVALS_READ_KEY: "r".repeat(40), LIVEOS_SIGNING_KEY: KEY, LIVEOS_DECISIONS_KEY: "d".repeat(40) };

  it("needs all four settings or none, a real key, and a key of its own for decisions", () => {
    expect(() => parseEnv(base)).not.toThrow();
    expect(() => parseEnv(all)).not.toThrow();
    for (const name of ["APPROVALS_URL", "APPROVALS_READ_KEY", "LIVEOS_SIGNING_KEY", "LIVEOS_DECISIONS_KEY"]) {
      expect(() => parseEnv({ ...all, [name]: "" }), name).toThrow(name);
    }
    expect(() => parseEnv({ ...all, LIVEOS_DECISIONS_KEY: all.APPROVALS_READ_KEY })).toThrow("anything else");
    expect(() => parseEnv({ ...all, LIVEOS_SIGNING_KEY: WRONG })).toThrow(/signing-key\.mjs/);
    expect(() => parseEnv({ ...all, LIVEOS_SIGNING_KEY: WRONG })).not.toThrow(new RegExp(WRONG));
  });

  it("the list of tools: exact pairs only, empty by default, and never one of the four kinds", () => {
    expect(parseEnv(all).LIVEOS_APPROVABLE_TOOLS).toEqual(new Set());
    expect(parseEnv({ ...all, LIVEOS_APPROVABLE_TOOLS: " exa__search=read, files__write=write ," }).LIVEOS_APPROVABLE_TOOLS).toEqual(PERMITTED);
    for (const bad of ["exa__search", "exa__search=full", "*=read", "exa__*=read", "github__delete_file=write", "vault__read=read", "stripe__create_payment=write", "x__make_admin=write"]) {
      expect(() => parseEnv({ ...all, LIVEOS_APPROVABLE_TOOLS: `exa__search=read,${bad}` }), bad).toThrow("LIVEOS_APPROVABLE_TOOLS");
    }
  });

  it.each(["ts", "occurredAt", "occurred_at", "created_at", "createdAt", "timestamp", "time"])(
    "24 hours from Notify's own time, given as %s, whatever the sender writes inside", (field) => {
      const approval = { agent: "Researcher", tool: "exa__search", access: "read", reason: "Проверка.", task: { id: "FT-1", title: "Версии" }, requestedAt: at(6 * HOUR), expiresAt: at(90 * HOUR) };
      for (const value of [at(0), T0, T0 / 1000]) {
        const events = [{ id: "aaaa1111", type: "approval_request", source: "Archestra", title: "Липсва инструмент", [field]: value, approval }];
        const [request] = readRequests(events, T0);
        expect(request).toMatchObject({ requestedAt: at(0) });
        expect(readEvents(events)[0]).toMatchObject({ occurredAt: at(0) }); // the message shows the same time
        db = openDb(":memory:");
        book = open();
        book.ingest(doc(0, request), T0);
        const [item] = book.list(T0);
        expect(item!.expiresAt).toBe(at(24 * HOUR));
        expect(book.decide(item!.id, "approve", item!.digest, T0 + 24 * HOUR)).toBe("expired");
        expect(book.decide(item!.id, "approve", item!.digest, T0 + 24 * HOUR - 1)).toBe("written");
        expect(readRequests(events, T0 + 24 * HOUR - 1)).toHaveLength(1);
        expect(readRequests(events, T0 + 24 * HOUR)).toHaveLength(0);
      }
    });

  it("without a time from Notify a request is unreadable, and never gets one from its sender", () => {
    const approval = { agent: "Researcher", tool: "exa__search", access: "read", reason: "Проверка.", task: { id: "FT-1", title: "Версии" }, requestedAt: at(0) };
    for (const extra of [{}, { ts: "вчера" }, { ts: "вчера", createdAt: at(0) }]) {
      expect(readRequests([{ id: "aaaa1111", type: "approval_request", approval, ...extra }], T0)).toEqual([{ id: "notify-aaaa1111" }]);
    }
  });

  it("more requests than Live OS takes are not cut in silence", () => {
    const many = readRequests(Array.from({ length: 201 }, (_, i) => ({ id: `e${1000 + i}`, ts: at(0), type: "approval_request" })), T0);
    expect(many).toHaveLength(201);
    expect(() => book.ingest(doc(0, ...many), T0)).toThrow();
  });

  it("takes requests out of Notify events, with Notify's time, and never loses one without details", () => {
    const details = { agent: "Researcher", tool: "exa__search", access: "read", reason: "Проверка.", task: { id: "FT-1", title: "Версии" }, requestedAt: at(9 * HOUR), privateNote: "LEAK" };
    const event = (id: string, extra: object) => ({ id, ts: at(0), type: "approval_request", source: "Archestra", title: "Липсва инструмент", ...extra });
    const requests = readRequests([
      event("aaaa", { approval: details }), event("bbbb", { body: `Виж в Live OS.\napproval: ${JSON.stringify(details)}` }),
      event("cccc", { body: "Без подробности" }), event("dddd", { type: "alarm" }), event("eeee", { ts: at(-25 * HOUR) }),
      event("ffff", { ts: T0 / 1000, approval: details }),
    ], T0);
    expect(requests.map((r) => r.id)).toEqual(["notify-aaaa", "notify-bbbb", "notify-cccc", "notify-ffff"]);
    expect(JSON.stringify(requests)).not.toContain("LEAK");
    book.ingest(doc(0, ...requests), T0);
    expect(book.rejected).toBe(1);
    expect(book.list(T0).map((i) => i.requestedAt)).toEqual([at(0), at(0), at(0)]);
    expect(withoutRequest(`Виж в Live OS.\napproval: ${JSON.stringify(details)}`)).toBe("Виж в Live OS.");
  });
});

it("keeps pending deep links beyond the first 100 and caps history, not decisions", () => {
  book.ingest(doc(0, ...Array.from({ length: 150 }, (_, i) => ask(String(i).padStart(3, "0")))), T0);
  expect(book.list(T0)).toHaveLength(150);
  expect(book.decide("request-149", "deny", digest("149"), T0)).toBe("written");
  expect(book.list(T0).filter((i) => i.status === "pending")).toHaveLength(149);
  expect(book.list(T0 + 25 * HOUR)).toHaveLength(100);
});

describe("smart alarms", () => {
  it("a later task_done with the same reference resolves the alarm at once", () => {
    const items = readEvents({ events: [
      { id: "1", ts: "2027-01-02T00:59:00Z", type: "bot_stuck", source: "jarvis-3", title: "Jarvis: LIVEOS-FIX-J3-20270102 verify partial", body: "blocked" },
      { id: "2", ts: "2027-01-02T01:20:00Z", type: "task_done", source: "jarvis-3", title: "Jarvis: LIVEOS-FIX-J3-20270102 DONE", body: "tracking closed" },
      { id: "3", ts: "2027-01-02T01:25:00Z", type: "alarm", source: "ops", title: "Other problem OTHER-REF-1", body: "still open" },
    ] });
    expect(items.find((i) => i.id === "notify/1")).toMatchObject({ transition: "recovered" });
    expect(items.find((i) => i.id === "notify/3")?.transition).toBeUndefined();
  });
});
