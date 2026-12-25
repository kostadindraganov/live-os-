import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  BridgeBook, type BridgePorts, type BridgeRequest, checkDecision, digestOf, runBridge, verifyDecision,
} from "../../bridge/bridge.mts";

const T0 = Date.parse("2026-12-25T16:00:00Z");
const ISSUER = "https://live.kokimoto.net";
const { privateKey, publicKey } = generateKeyPairSync("ed25519");
const publicBase64 = publicKey.export({ format: "der", type: "spki" }).toString("base64");

const request: BridgeRequest = {
  id: "notify-abc", agent: "Researcher", tool: "duckdb_corpus_read__list_tables", access: "read",
  reason: "Трябва да види таблиците.", task: { id: "188", title: "Преглед" },
  requestedAt: new Date(T0).toISOString(),
};

function token(claims: Record<string, unknown> = {}, key = privateKey): string {
  const part = (v: object) => Buffer.from(JSON.stringify(v)).toString("base64url");
  const kid = createHash("sha256").update(Buffer.from(publicBase64, "base64")).digest("hex").slice(0, 16);
  const text = `${part({ alg: "EdDSA", typ: "liveos-decision+jwt", kid })}.${part({
    iss: ISSUER, jti: request.id, decision: "approve", agent: request.agent, tool: request.tool,
    access: request.access, task: request.task.id, digest: digestOf(request),
    iat: T0 / 1000, exp: T0 / 1000 + 3600, ...claims,
  })}`;
  return `${text}.${sign(null, Buffer.from(text), key).toString("base64url")}`;
}

function ports(over: Partial<BridgePorts> = {}): BridgePorts & { assigned: string[]; removed: string[]; held: Set<string> } {
  const assigned: string[] = [];
  const removed: string[] = [];
  const held = new Set<string>();
  return {
    assigned, removed, held,
    requests: async () => [request],
    decision: async () => ({ status: "approved", token: token() }),
    resolveAgent: async () => "agent-1",
    resolveTool: async () => "tool-1",
    hasTool: async (a, t) => held.has(`${a}/${t}`),
    assign: async (a, t) => { assigned.push(`${a}/${t}`); held.add(`${a}/${t}`); },
    remove: async (a, t) => { removed.push(`${a}/${t}`); held.delete(`${a}/${t}`); },
    log: () => {},
    ...over,
  };
}

const config = { issuer: ISSUER, publicKey: publicBase64, allowlist: new Set([`${request.tool}=read`]), grantMs: 4 * 3600_000 };
const book = () => new BridgeBook(join(mkdtempSync(join(tmpdir(), "bridge-")), "bridge.db"));

describe("bridge: token checks", () => {
  it("accepts a real signed approval", () => {
    expect(verifyDecision(token(), publicBase64, ISSUER, T0).decision).toBe("approve");
  });
  it("refuses a forged signature", () => {
    const other = generateKeyPairSync("ed25519").privateKey;
    expect(() => verifyDecision(token({}, other), publicBase64, ISSUER, T0)).toThrow("signature");
  });
  it("refuses an expired token (410 case) and a future one", () => {
    expect(() => verifyDecision(token({ exp: T0 / 1000 - 1 }), publicBase64, ISSUER, T0)).toThrow("expired");
    expect(() => verifyDecision(token({ iat: T0 / 1000 + 3600 }), publicBase64, ISSUER, T0)).toThrow("future");
  });
  it("refuses wrong issuer and wrong header", () => {
    expect(() => verifyDecision(token({ iss: "https://evil.example" }), publicBase64, ISSUER, T0)).toThrow("issuer");
  });
});

describe("bridge: decision checks", () => {
  const claims = () => verifyDecision(token(), publicBase64, ISSUER, T0);
  it("passes the exact request on the allowlist", () => {
    expect(checkDecision(claims(), request, config.allowlist)).toBeNull();
  });
  it("refuses denial, mismatch, empty allowlist and forbidden words", () => {
    expect(checkDecision({ ...claims(), decision: "deny" }, request, config.allowlist)).toBe("not approved");
    expect(checkDecision({ ...claims(), agent: "Other" }, request, config.allowlist)).toBe("agent mismatch");
    expect(checkDecision({ ...claims(), task: "189" }, request, config.allowlist)).toBe("task mismatch");
    expect(checkDecision({ ...claims(), digest: "0".repeat(64) }, request, config.allowlist)).toBe("digest mismatch");
    expect(checkDecision(claims(), { ...request, task: { id: "free-text", title: "x" } }, config.allowlist)).toBe("task is not a board task");
    expect(checkDecision(claims(), request, new Set())).toBe("not on the bridge allowlist");
    expect(checkDecision(claims(), { ...request, reason: "Трябва паролата." }, config.allowlist)).toBe("forbidden words");
  });
});

describe("bridge: full cycle", () => {
  it("grants once, refuses the second run, revokes at the hard end", async () => {
    const b = book();
    const p = ports();
    expect(await runBridge(config, p, b, T0)).toMatchObject({ granted: 1, refused: 0 });
    expect(p.assigned).toEqual(["agent-1/tool-1"]);
    expect(b.state(request.id)).toBe("granted");
    // Second run with the same yes: nothing more is given (409 case).
    expect(await runBridge(config, p, b, T0 + 60_000)).toMatchObject({ granted: 0 });
    expect(p.assigned).toHaveLength(1);
    // Hard end: taken away, once.
    expect(await runBridge(config, p, b, T0 + config.grantMs + 1)).toMatchObject({ revoked: 1 });
    expect(p.removed).toEqual(["agent-1/tool-1"]);
    expect(b.state(request.id)).toBe("revoked");
    expect(await runBridge(config, p, b, T0 + config.grantMs + 2)).toMatchObject({ revoked: 0, granted: 0 });
  });

  it("20 parallel runs give the tool once", async () => {
    const b = book();
    const p = ports();
    const results = await Promise.all(Array.from({ length: 20 }, () => runBridge(config, p, b, T0)));
    expect(results.reduce((n, r) => n + r.granted, 0)).toBe(1);
    expect(p.assigned).toHaveLength(1);
  });

  it("a failed give burns the yes and never retries", async () => {
    const b = book();
    const p = ports({ assign: async () => { throw new Error("archestra down"); } });
    expect(await runBridge(config, p, b, T0)).toMatchObject({ granted: 0, refused: 1 });
    expect(b.state(request.id)).toBe("failed");
    const good = ports();
    expect(await runBridge(config, good, b, T0 + 60_000)).toMatchObject({ granted: 0 });
    expect(good.assigned).toHaveLength(0);
  });

  it("already had: gives nothing, takes nothing away", async () => {
    const b = book();
    const p = ports();
    p.held.add("agent-1/tool-1");
    expect(await runBridge(config, p, b, T0)).toMatchObject({ granted: 0 });
    expect(b.state(request.id)).toBe("already_had");
    expect(p.assigned).toHaveLength(0);
    expect(await runBridge(config, p, b, T0 + config.grantMs + 1)).toMatchObject({ revoked: 0 });
    expect(p.held.has("agent-1/tool-1")).toBe(true);
  });

  it("a stale yes is never carried out", async () => {
    const b = book();
    const p = ports();
    expect(await runBridge(config, p, b, T0 + 6 * 60_000)).toMatchObject({ granted: 0, refused: 1 });
    expect(p.assigned).toHaveLength(0);
  });

  it("crash after claim reconciles without giving again", async () => {
    const b = book();
    const p = ports();
    b.claim(request, T0, "agent-1", "tool-1", T0 + config.grantMs);
    p.held.add("agent-1/tool-1"); // the give had landed before the crash
    expect(await runBridge(config, p, b, T0 + 60_000)).toMatchObject({ granted: 0 });
    expect(b.state(request.id)).toBe("granted");
    expect(p.assigned).toHaveLength(0);
    expect(await runBridge(config, p, b, T0 + config.grantMs + 1)).toMatchObject({ revoked: 1 });
  });

  it("failed take-away alarms and retries, even with grants off", async () => {
    const b = book();
    const p = ports();
    await runBridge(config, p, b, T0);
    const stuck = ports({ held: p.held, remove: async () => { throw new Error("archestra down"); } } as Partial<BridgePorts>);
    stuck.held = p.held;
    expect(await runBridge({ ...config, grantsEnabled: false }, stuck, b, T0 + config.grantMs + 1))
      .toMatchObject({ revoked: 0, revokeFailed: 1 });
    expect(b.state(request.id)).toBe("granted");
    expect(await runBridge({ ...config, grantsEnabled: false }, p, b, T0 + config.grantMs + 2))
      .toMatchObject({ revoked: 1, granted: 0 });
  });

  it("pending and denied give nothing", async () => {
    const b = book();
    const pending = ports({ decision: async () => ({ status: "pending", token: null }) });
    expect(await runBridge(config, pending, b, T0)).toMatchObject({ pending: 1, granted: 0 });
    const denied = ports({ decision: async () => ({ status: "denied", token: token({ decision: "deny" }) }) });
    expect(await runBridge(config, denied, b, T0)).toMatchObject({ granted: 0, refused: 1 });
    expect(denied.assigned).toHaveLength(0);
  });
});
