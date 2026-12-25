// Live OS approvals bridge. Runs on ops-scripts from a systemd timer, once a minute.
// Live OS only signs Kostadin's answer. This program is the only one that gives a tool,
// and only after every check below passes. It is off unless BRIDGE_ENABLED=1.
//
// Order of safety: verify the signature and every field, check our own allowlist,
// claim the request id in sqlite, and only then give the tool. A claim that fails
// to give is burned on purpose: a second run never gives twice.
import { createHash, createPublicKey, verify } from "node:crypto";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

export interface BridgeRequest {
  id: string;
  agent: string;
  tool: string;
  access: string;
  reason: string;
  task: { id: string; title: string };
  requestedAt: string;
  expiresAt?: string;
  actionHash?: string;
}

export interface DecisionClaims {
  iss: string;
  jti: string;
  decision: string;
  agent: string;
  tool: string;
  access: string;
  task: string;
  digest?: string;
  actionHash?: string;
  iat: number;
  exp: number;
}

/** The same second lock as Live OS: these words anywhere mean never from here. */
const FORBIDDEN: [stems: string[], words: string[]][] = [
  [["admin", "superuser", "permission", "privilege", "impersonat", "админ", "привилег"], ["root", "sudo", "owner", "grant", "role", "roles", "права", "правата", "роля"]],
  [["password", "passwd", "secret", "credential", "apikey", "privatekey", "парол", "тайна", "тайни"], ["vault", "token", "tokens", "key", "keys", "env", "сейф", "сейфа", "ключ", "ключа", "ключове", "ключовете"]],
  [["payment", "purchas", "checkout", "invoice", "billing", "refund", "subscri", "плащ", "плати", "покупк", "фактур", "абонамент"], ["pay", "buy", "order", "transfer", "payout", "купи", "купува", "пари", "парите", "превод"]],
  [["delete", "remove", "destroy", "truncate", "uninstall", "purge", "erase", "изтри", "триене", "премах", "унищож"], ["drop", "wipe", "prune", "rm", "trash", "reset", "трие", "трий", "затрий"]],
];

export function forbiddenIn(...texts: string[]): boolean {
  const text = texts.join(" ").normalize("NFKC").replace(/(\p{Ll})(\p{Lu})/gu, "$1 $2").toLowerCase();
  const words = new Set(text.split(/[^\p{L}\p{N}]+/u));
  const joined = text.replace(/[-_.:/ ]+/g, "");
  return FORBIDDEN.some(([stems, alone]) => stems.some((s) => joined.includes(s)) || alone.some((w) => words.has(w)));
}

/**
 * A refusal that no later run can change: the answer is authentic, and Live OS keeps one
 * answer per id forever. Anything else (network, lookup, an answer we cannot authenticate) is tried again.
 */
export class FinalRefusal extends Error {}

/** The one check that depends on our own settings, not on the signed answer. Its yes goes stale in minutes anyway. */
const NOT_ALLOWED = "not on the bridge allowlist";

/** Verifies the compact JWS. Throws with a plain reason; never returns unverified claims. */
export function verifyDecision(token: string, publicKeyBase64: string, issuer: string, now = Date.now()): DecisionClaims {
  const parts = token.split(".");
  if (parts.length !== 3) throw new Error("token shape");
  const [head, body, signature] = parts as [string, string, string];
  const header = JSON.parse(Buffer.from(head, "base64url").toString("utf8")) as Record<string, unknown>;
  if (header.alg !== "EdDSA" || header.typ !== "liveos-decision+jwt") throw new Error("token header");
  const kid = createHash("sha256").update(Buffer.from(publicKeyBase64, "base64")).digest("hex").slice(0, 16);
  if (header.kid !== kid) throw new Error("token key id");
  const key = createPublicKey({ key: Buffer.from(publicKeyBase64, "base64"), format: "der", type: "spki" });
  if (!verify(null, Buffer.from(`${head}.${body}`), key, Buffer.from(signature, "base64url"))) {
    throw new Error("signature");
  }
  const claims = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as DecisionClaims;
  if (claims.iss !== issuer) throw new Error("issuer");
  if (typeof claims.exp !== "number" || claims.exp * 1000 <= now) throw new FinalRefusal("expired");
  if (typeof claims.iat !== "number" || claims.iat * 1000 > now + 5 * 60_000) throw new Error("issued in the future");
  return claims;
}

/** The fingerprint Live OS signs, recomputed from the request we hold. Field order is the contract. */
export function digestOf(request: BridgeRequest): string {
  const fields = [request.id, request.agent, request.tool, request.access, request.reason,
    request.task.id, request.task.title, request.requestedAt, request.expiresAt ?? null, request.actionHash ?? null];
  return createHash("sha256").update(JSON.stringify(fields)).digest("hex");
}

/** Every field of the signed answer must be the request we hold, and the pair must be on our own list. */
export function checkDecision(
  claims: DecisionClaims,
  request: BridgeRequest,
  allowlist: ReadonlySet<string>,
): string | null {
  if (claims.decision !== "approve") return "not approved";
  if (!/^#?\d{1,9}$/.test(request.task.id)) return "task is not a board task";
  if (claims.jti !== request.id) return "request mismatch";
  if (claims.agent !== request.agent) return "agent mismatch";
  if (claims.tool !== request.tool) return "tool mismatch";
  if (claims.access !== request.access) return "access mismatch";
  if (claims.task !== request.task.id) return "task mismatch";
  if ((claims.actionHash ?? undefined) !== (request.actionHash ?? undefined)) return "action mismatch";
  if (forbiddenIn(request.tool, request.access, request.reason, request.task.id, request.task.title)) return "forbidden words";
  if (!claims.digest || claims.digest !== digestOf(request)) return "digest mismatch";
  if (!allowlist.has(`${request.tool}=${request.access}`)) return NOT_ALLOWED;
  return null;
}

export class BridgeBook {
  private readonly db: DatabaseSync;
  constructor(path: string) {
    this.db = new DatabaseSync(path);
    this.db.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL; PRAGMA busy_timeout = 5000;");
    this.db.exec(`CREATE TABLE IF NOT EXISTS bridge_grants (
      jti TEXT PRIMARY KEY, agent TEXT NOT NULL, tool TEXT NOT NULL, access TEXT NOT NULL,
      task TEXT NOT NULL, state TEXT NOT NULL, claimed_at INTEGER NOT NULL,
      revoke_at INTEGER, agent_id TEXT, tool_id TEXT, note TEXT)`);
    // Apart from the grants on purpose: nothing here is ever given, reconciled or taken away.
    this.db.exec(`CREATE TABLE IF NOT EXISTS bridge_refusals (
      jti TEXT PRIMARY KEY, reason TEXT NOT NULL, refused_at INTEGER NOT NULL)`);
  }
  /** Records a final refusal. True only the first time, so it is counted and logged once. */
  refuse(jti: string, reason: string, now: number): boolean {
    return this.db.prepare(
      "INSERT INTO bridge_refusals (jti, reason, refused_at) VALUES (?, ?, ?) ON CONFLICT (jti) DO NOTHING",
    ).run(jti, reason, now).changes === 1;
  }
  refusal(jti: string): string | null {
    const row = this.db.prepare("SELECT reason FROM bridge_refusals WHERE jti = ?").get(jti) as { reason: string } | undefined;
    return row?.reason ?? null;
  }
  /** True only for the first claim of this jti, ever, and never after a final refusal. The database decides. */
  claim(request: BridgeRequest, now: number, agentId: string, toolId: string, revokeAt: number): boolean {
    const { changes } = this.db.prepare(
      `INSERT INTO bridge_grants (jti, agent, tool, access, task, state, claimed_at, revoke_at, agent_id, tool_id)
       SELECT ?, ?, ?, ?, ?, 'claimed', ?, ?, ?, ?
       WHERE NOT EXISTS (SELECT 1 FROM bridge_refusals WHERE jti = ?) ON CONFLICT (jti) DO NOTHING`,
    ).run(request.id, request.agent, request.tool, request.access, request.task.id, now, revokeAt, agentId, toolId, request.id);
    return changes === 1;
  }
  /** Claimed but never marked granted: a crash or a timeout left the truth unknown. */
  unfinished(): { jti: string; agent_id: string; tool_id: string; revoke_at: number }[] {
    return this.db.prepare(
      `SELECT jti, agent_id, tool_id, revoke_at FROM bridge_grants WHERE state = 'claimed'`,
    ).all() as unknown as { jti: string; agent_id: string; tool_id: string; revoke_at: number }[];
  }
  mark(jti: string, state: string, extra: { revokeAt?: number; agentId?: string; toolId?: string; note?: string } = {}): void {
    this.db.prepare(
      `UPDATE bridge_grants SET state = ?, revoke_at = COALESCE(?, revoke_at),
       agent_id = COALESCE(?, agent_id), tool_id = COALESCE(?, tool_id), note = ? WHERE jti = ?`,
    ).run(state, extra.revokeAt ?? null, extra.agentId ?? null, extra.toolId ?? null, extra.note ?? null, jti);
  }
  due(now: number): { jti: string; agent_id: string; tool_id: string }[] {
    return this.db.prepare(
      `SELECT jti, agent_id, tool_id FROM bridge_grants
       WHERE state = 'granted' AND revoke_at IS NOT NULL AND revoke_at <= ?`,
    ).all(now) as unknown as { jti: string; agent_id: string; tool_id: string }[];
  }
  state(jti: string): string | null {
    const row = this.db.prepare("SELECT state FROM bridge_grants WHERE jti = ?").get(jti) as { state: string } | undefined;
    return row?.state ?? null;
  }
}

/* ---------- the outside world, behind small functions the tests replace ---------- */

export interface BridgePorts {
  requests(): Promise<BridgeRequest[]>;
  decision(id: string): Promise<{ status: string; token: string | null } | null>;
  resolveAgent(name: string): Promise<string>;
  resolveTool(name: string): Promise<string>;
  hasTool(agentId: string, toolId: string): Promise<boolean>;
  assign(agentId: string, toolId: string): Promise<void>;
  remove(agentId: string, toolId: string): Promise<void>;
  log(line: string): void;
}

export interface BridgeConfig {
  issuer: string;
  publicKey: string;
  allowlist: ReadonlySet<string>;
  /** Hard end of a grant, whatever the task does. */
  grantMs: number;
  /** A yes older than this is never carried out. Default 5 minutes. */
  maxDecisionAgeMs?: number;
  /** False: no new grants, but take-aways still run. */
  grantsEnabled?: boolean;
}

export async function runBridge(
  config: BridgeConfig,
  ports: BridgePorts,
  book: BridgeBook,
  now = Date.now(),
): Promise<{ granted: number; refused: number; revoked: number; pending: number; revokeFailed: number }> {
  const counts = { granted: 0, refused: 0, revoked: 0, pending: 0, revokeFailed: 0 };
  const takeAway = async (jti: string, agentId: string, toolId: string): Promise<boolean> => {
    try {
      await ports.remove(agentId, toolId);
      if (await ports.hasTool(agentId, toolId)) throw new Error("still assigned after remove");
      book.mark(jti, "revoked");
      counts.revoked++;
      ports.log(`revoked ${jti}`);
      return true;
    } catch {
      counts.revokeFailed++;
      ports.log(`ALARM revoke failed ${jti}, will retry next run`);
      return false;
    }
  };
  // Take away first: an expired grant must not wait behind new requests.
  // This runs even when new grants are switched off.
  for (const grant of book.due(now)) await takeAway(grant.jti, grant.agent_id, grant.tool_id);
  // A crash between claim and mark leaves the truth unknown. Reconcile, never re-give:
  // if the tool is there, it is a grant with its recorded hard end; if not, the yes is burned.
  for (const grant of book.unfinished()) {
    try {
      if (await ports.hasTool(grant.agent_id, grant.tool_id)) {
        if (grant.revoke_at <= now) await takeAway(grant.jti, grant.agent_id, grant.tool_id);
        else {
          book.mark(grant.jti, "granted", { note: "reconciled after crash" });
          ports.log(`reconciled ${grant.jti} as granted until ${new Date(grant.revoke_at).toISOString()}`);
        }
      } else {
        book.mark(grant.jti, "failed", { note: "not assigned after crash" });
        ports.log(`reconciled ${grant.jti} as failed`);
      }
    } catch {
      ports.log(`reconcile failed ${grant.jti}, will retry next run`);
    }
  }
  if (config.grantsEnabled === false) return counts;

  // Final: written down, counted and logged once. Later runs skip it in silence.
  const refuseForGood = (id: string, reason: string): void => {
    if (!book.refuse(id, reason, now)) return;
    counts.refused++;
    ports.log(`refused ${id}: ${reason}, final`);
  };
  // Not final: counted and logged every time, and tried again next run.
  const refuseForNow = (id: string, reason: string): void => {
    counts.refused++;
    ports.log(`refused ${id}: ${reason}`);
  };

  // One id, one content. The same id with different content can only be refused.
  const byId = new Map<string, BridgeRequest>();
  const changed = new Set<string>();
  for (const request of await ports.requests()) {
    const before = byId.get(request.id);
    if (before && digestOf(before) !== digestOf(request)) changed.add(request.id);
    byId.set(request.id, request);
  }
  for (const request of byId.values()) {
    if (book.state(request.id) !== null) continue; // already claimed once, never again
    if (book.refusal(request.id) !== null) continue; // refused for good, already logged
    if (changed.has(request.id)) {
      refuseForGood(request.id, "two versions");
      continue;
    }
    const answer = await ports.decision(request.id).catch(() => null);
    if (!answer || answer.status === "pending" || !answer.token) {
      counts.pending++;
      continue;
    }
    let claims: DecisionClaims;
    try {
      claims = verifyDecision(answer.token, config.publicKey, config.issuer, now);
    } catch (error) {
      if (error instanceof FinalRefusal) refuseForGood(request.id, error.message);
      else refuseForNow(request.id, (error as Error).message);
      continue;
    }
    if (now - claims.iat * 1000 > (config.maxDecisionAgeMs ?? 5 * 60_000)) {
      refuseForGood(request.id, "decision is stale");
      continue;
    }
    const problem = checkDecision(claims, request, config.allowlist);
    if (problem) {
      if (problem === NOT_ALLOWED) refuseForNow(request.id, problem);
      else refuseForGood(request.id, problem);
      continue;
    }
    let agentId: string;
    let toolId: string;
    try {
      agentId = await ports.resolveAgent(request.agent);
      toolId = await ports.resolveTool(request.tool);
    } catch (error) {
      refuseForNow(request.id, (error as Error).message.slice(0, 200));
      continue;
    }
    const revokeAt = Math.min(claims.exp * 1000, now + config.grantMs);
    if (!book.claim(request, now, agentId, toolId, revokeAt)) {
      refuseForNow(request.id, "already used");
      continue;
    }
    try {
      if (await ports.hasTool(agentId, toolId)) {
        // It was already theirs. We give nothing and later take nothing away.
        book.mark(request.id, "already_had");
        ports.log(`already had ${request.tool}: ${request.agent}, nothing given`);
        continue;
      }
      await ports.assign(agentId, toolId);
      if (!(await ports.hasTool(agentId, toolId))) throw new Error("assign not confirmed");
      book.mark(request.id, "granted", { revokeAt, agentId, toolId });
      counts.granted++;
      ports.log(`granted ${request.tool}=${request.access} to ${request.agent} for task ${request.task.id}, revoke at ${new Date(revokeAt).toISOString()}`);
    } catch (error) {
      // Unknown truth: try to take it back at once, then burn the yes either way.
      const back = await ports.remove(agentId, toolId)
        .then(async () => !(await ports.hasTool(agentId, toolId)))
        .catch(() => false);
      book.mark(request.id, back ? "failed" : "claimed", { note: (error as Error).message.slice(0, 200) });
      if (!back) counts.revokeFailed++;
      counts.refused++;
      ports.log(`failed ${request.id}: ${(error as Error).message.slice(0, 200)}${back ? "" : " ALARM may still be assigned"}`);
    }
  }
  return counts;
}

/* ---------- real ports ---------- */

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);

async function fetchJson(url: string, headers: Record<string, string>, body?: unknown): Promise<unknown> {
  const response = await fetch(url, {
    method: body === undefined ? "GET" : "POST",
    headers: { Accept: "application/json", ...(body === undefined ? {} : { "Content-Type": "application/json" }), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
    redirect: "manual",
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) throw new Error(`${new URL(url).pathname} answered ${response.status}`);
  return response.json();
}

export interface BridgeEnv {
  collectorUrl: string;
  collectorKey: string;
  liveosUrl: string;
  decisionsKey: string;
  archestraUrl: string;
  archestraKey: string;
}

export function realPorts(env: BridgeEnv, log: (line: string) => void): BridgePorts {
  const archestra = { Authorization: env.archestraKey };
  return {
    async requests() {
      const doc = await fetchJson(`${env.collectorUrl}/approvals`, { Authorization: `Bearer ${env.collectorKey}` });
      if (!isObject(doc) || !Array.isArray(doc.requests)) throw new Error("collector approvals shape");
      // Only complete requests can be carried out. An id alone stays a message in Аларми.
      return doc.requests.filter((r): r is BridgeRequest =>
        isObject(r) && typeof r.id === "string" && typeof r.agent === "string" && typeof r.tool === "string" &&
        typeof r.access === "string" && typeof r.reason === "string" && isObject(r.task) &&
        typeof r.task.id === "string" && typeof r.task.title === "string" && typeof r.requestedAt === "string");
    },
    async decision(id) {
      try {
        const doc = await fetchJson(`${env.liveosUrl}/api/decisions/${encodeURIComponent(id)}`,
          { Authorization: `Bearer ${env.decisionsKey}` });
        return isObject(doc) && typeof doc.status === "string"
          ? { status: doc.status, token: typeof doc.token === "string" ? doc.token : null }
          : null;
      } catch (error) {
        if ((error as Error).message.endsWith("answered 404")) return null;
        throw error;
      }
    },
    async resolveAgent(name) {
      const found: string[] = [];
      for (let offset = 0; offset < 2000; offset += 100) {
        const page = await fetchJson(
          `${env.archestraUrl}/api/agents?agentTypes=agent&includeTools=false&limit=100&offset=${offset}&sortBy=name&sortDirection=asc`,
          archestra);
        if (!isObject(page) || !Array.isArray(page.data)) throw new Error("agents shape");
        for (const a of page.data) if (isObject(a) && a.name === name && typeof a.id === "string") found.push(a.id);
        if (!isObject(page.pagination) || page.pagination.hasNext !== true) break;
      }
      if (found.length !== 1) throw new Error(`agent ${name}: ${found.length} matches`);
      return found[0]!;
    },
    async resolveTool(name) {
      const page = await fetchJson(
        `${env.archestraUrl}/api/agent-tools?search=${encodeURIComponent(name)}&limit=100&includeToolDetails=true`,
        archestra);
      if (!isObject(page) || !Array.isArray(page.data)) throw new Error("agent-tools shape");
      const ids = new Set<string>();
      for (const row of page.data) {
        if (isObject(row) && isObject(row.tool) && row.tool.name === name && typeof row.tool.id === "string") ids.add(row.tool.id);
      }
      if (ids.size !== 1) throw new Error(`tool ${name}: ${ids.size} matches`);
      return [...ids][0]!;
    },
    async hasTool(agentId, toolId) {
      for (let offset = 0; offset < 2000; offset += 100) {
        const page = await fetchJson(
          `${env.archestraUrl}/api/agent-tools?agentId=${encodeURIComponent(agentId)}&limit=100&offset=${offset}&includeToolDetails=true`,
          archestra);
        if (!isObject(page) || !Array.isArray(page.data)) throw new Error("agent-tools shape");
        if (page.data.some((row) => isObject(row) && isObject(row.tool) && row.tool.id === toolId)) return true;
        if (!isObject(page.pagination) || page.pagination.hasNext !== true) return false;
      }
      throw new Error("agent-tools too many");
    },
    async assign(agentId, toolId) {
      const doc = await fetchJson(`${env.archestraUrl}/api/agents/tools/bulk-assign`, archestra,
        { assignments: [{ agentId, toolId, credentialResolutionMode: "dynamic", resolveAtCallTime: true }] });
      if (!isObject(doc) || !Array.isArray(doc.succeeded) || doc.succeeded.length !== 1) {
        throw new Error("bulk-assign did not confirm");
      }
    },
    async remove(agentId, toolId) {
      const doc = await fetchJson(`${env.archestraUrl}/api/agents/tools/bulk-update`, archestra,
        { assignments: [], removals: [{ agentId, toolId }] });
      if (!isObject(doc)) throw new Error("bulk-update shape");
    },
    log,
  };
}

/* ---------- main ---------- */

function readKeyFile(env: NodeJS.ProcessEnv, name: string): string {
  const file = env[`${name}_FILE`];
  const value = (file ? readFileSync(file, "utf8") : env[name] ?? "").trim();
  if (!value || /\s/.test(value)) throw new Error(`${name} is missing or not one line`);
  return value;
}

async function main(): Promise<void> {
  const env = process.env;
  const grantsEnabled = env.BRIDGE_ENABLED === "1";
  if (!grantsEnabled) console.log("[bridge] new grants off, take-aways still run");
  const allowlist = new Set((env.BRIDGE_ALLOWLIST ?? "").split(",").map((s) => s.trim()).filter(Boolean));
  for (const item of allowlist) {
    if (!/^[a-z0-9][a-z0-9._:/-]{0,119}=(?:read|write)$/i.test(item) || forbiddenIn(item.split("=")[0]!)) {
      throw new Error(`BRIDGE_ALLOWLIST entry refused: ${item}`);
    }
  }
  const grantHours = Number(env.BRIDGE_GRANT_HOURS ?? 1);
  if (!(grantHours > 0 && grantHours <= 24)) throw new Error("BRIDGE_GRANT_HOURS must be 0-24");
  const config: BridgeConfig = {
    issuer: (env.LIVEOS_URL ?? "https://live.kokimoto.net").replace(/\/$/, ""),
    publicKey: readKeyFile(env, "BRIDGE_PUBLIC_KEY"),
    allowlist,
    grantMs: grantHours * 60 * 60 * 1000,
    maxDecisionAgeMs: Number(env.BRIDGE_DECISION_MAX_MINUTES ?? 5) * 60_000,
    grantsEnabled,
  };
  const ports = realPorts({
    collectorUrl: (env.COLLECTOR_URL ?? "http://100.68.57.2:8787").replace(/\/$/, ""),
    collectorKey: readKeyFile(env, "COLLECTOR_READ_KEY"),
    liveosUrl: config.issuer,
    decisionsKey: readKeyFile(env, "LIVEOS_DECISIONS_KEY"),
    archestraUrl: (env.ARCHESTRA_URL ?? "https://archestra.kokimoto.net").replace(/\/$/, ""),
    archestraKey: readKeyFile(env, "ARCHESTRA_KEY"),
  }, (line) => console.log(`[bridge] ${line}`));
  const stateDir = env.STATE_DIRECTORY ?? ".";
  const counts = await runBridge(config, ports, new BridgeBook(`${stateDir}/bridge.db`));
  console.log(`[bridge] done granted=${counts.granted} refused=${counts.refused} revoked=${counts.revoked} pending=${counts.pending} revokeFailed=${counts.revokeFailed}`);
  if (counts.revokeFailed > 0) process.exit(10); // a script found a problem: alarm, not silence
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(`[bridge] ${(error as Error).message}`);
    process.exit(1);
  });
}
