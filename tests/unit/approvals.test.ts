import { createPublicKey, generateKeyPairSync, verify } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { readRequests, withoutRequest } from "../../collector/approvals.mts";
import { REQUEST_LIFE_MS, barrierOf } from "@/lib/approvals";
import { ApprovalBook } from "@/server/approval-book";
import { openDb } from "@/server/db";
import { parseEnv } from "@/server/env";
import { Signer } from "@/server/signer";

const pair = generateKeyPairSync("ed25519");
const KEY = pair.privateKey.export({ format: "der", type: "pkcs8" }).toString("base64");
const T0 = Date.parse("2026-12-25T10:00:00Z");
const at = (ms: number) => new Date(T0 + ms).toISOString();
const HOUR = 3_600_000;
const ask = (id: string, extra: object = {}) => ({
  id: `request-${id}`, agent: "Researcher", tool: "exa__search", access: "read", reason: "Трябва да провери нови версии.",
  task: { id: "FT-412", title: "Преглед на версиите" }, requestedAt: at(0), ...extra,
});
const doc = (ms: number, ...requests: unknown[]) => ({ version: 1, generatedAt: at(ms), requests });

let db: ReturnType<typeof openDb>;
let book: ApprovalBook;
const open = (path = ":memory:") => new ApprovalBook(path === ":memory:" ? db : openDb(path), new Signer(KEY), "https://live.test");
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

  it("two processes on one file: only the first is written, and the row can be neither changed nor removed", () => {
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
    expect(book.list(T0).map((i) => [i.id, i.expiresAt])).toEqual([["request-long", at(24 * HOUR)], ["request-short", at(HOUR)]]);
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
    expect(book.rejected).toBe(7);
    expect(book.list(T0).map((i) => i.id)).toEqual(["request-good"]);
    expect(() => book.ingest(doc(1000, { id: "x" }), T0 + 1000)).toThrow("no readable requests");
  });
});

describe("approvals: what can never be allowed from here", () => {
  it.each([
    ["admin", "archestra__assign_admin"], ["admin", "coolify__grant_access"], ["secret", "vault__read"], ["secret", "archestra__getApiKey"],
    ["money", "stripe__create_payment"], ["money", "shop__buy"], ["deletion", "github__delete_file"], ["deletion", "db__dropTable"], ["deletion", "bulkdelete"],
  ])("%s: %s", (barrier, tool) => {
    expect(barrierOf({ tool, access: "write", reason: "Нужно е." })).toBe(barrier);
    book.ingest(doc(0, ask("1", { tool, access: "write" })), T0);
    expect(book.decide("request-1", "approve", digest("1"), T0)).toBe("not_allowed");
    expect(book.answer("request-1", T0)).toEqual({ status: "pending", token: null });
    expect(book.decide("request-1", "deny", digest("1"), T0)).toBe("written");
  });

  it("the reason counts too, and any access but reading and writing is refused", () => {
    const base = { tool: "files__write", access: "write" };
    expect(barrierOf({ ...base, reason: "Ще изтрие старите архиви." })).toBe("deletion");
    expect(barrierOf({ ...base, reason: "Трябва му паролата за базата." })).toBe("secret");
    expect(barrierOf({ ...base, reason: "Ще плати сметката." })).toBe("money");
    expect(barrierOf({ ...base, access: "full", reason: "Нужно е." })).toBe("access");
    expect(barrierOf({ ...base, reason: "Записва отчета за деня." })).toBeNull();
    expect(barrierOf({ tool: "monkey__payload_reader", access: "read", reason: "Чете." })).toBeNull();
  });

  it("text that looks like a key is hidden and cannot be allowed", () => {
    const secret = `ghp_${"a1".repeat(12)}`;
    book.ingest(doc(0, ask("1", { reason: `Ползва ${secret}` })), T0);
    expect(book.list(T0)[0]).toMatchObject({ reason: "Ползва [скрито]", barrier: "hidden" });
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
