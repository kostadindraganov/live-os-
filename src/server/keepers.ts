import {
  ActionEvent,
  FeedEnvelope,
  FeedItem,
  Id,
  type NodeView,
  Sight,
  SnapshotEnvelope,
  SourceLink,
  SourceNode,
} from "@/lib/contract";
import { CODEDEN_GATEWAYS } from "@/lib/coding-gateways";
import { PILLARS, PILLAR_IDS, isCore, isOperator, isPillar } from "@/lib/pillars";
import type { ProblemStatus } from "@/lib/repair";
import { MAX_CLOCK_SKEW_MS } from "@/lib/state";
import { publicId, scrub, scrubDeep } from "./scrub";
import { readWeek } from "./agent-week";
import { readRatings } from "./audit";
import { readBackups } from "./backups";
import { readHistory } from "./history";
import { readSupplies } from "./supplies";
import { readQm } from "./qm";
import { readStorage } from "./storage";
import { readWork, type Work } from "./work";

/** A missing system is dropped only after this many good snapshots in a row without it. */
export const MISSES_BEFORE_REMOVAL = 3;

/** The source answered, but nothing in the answer can be used. */
export class UnusablePayload extends Error {
  override name = "UnusablePayload";
}

/** A bounded memory. What keeps coming back stays, what is no longer seen is forgotten first. */
class Recent<V> {
  private map = new Map<string, V>();
  constructor(private readonly limit = 10_000) {}

  get = (key: string) => this.map.get(key);

  set(key: string, value: V): void {
    this.map.delete(key);
    this.map.set(key, value);
    if (this.map.size > this.limit) this.map.delete(this.map.keys().next().value!);
  }
}

/** Remembers which document was accepted last. Older, repeated and future ones change nothing. */
export abstract class Keeper {
  private highWater = -Infinity;
  private firstSeen = new Recent<number>();
  /** When the accepted document was made. Not when we last asked for it. */
  generatedAt: string | null = null;
  /** Rows of the accepted document that could not be read. */
  rejected = 0;

  /** true: a new document was accepted. false: it was old or repeated, so nothing was learned. */
  abstract ingest(payload: unknown, now?: number): boolean;

  /**
   * When this document first reached us, or null if it is not newer than the accepted one.
   * Judging it by that moment every time means that asking again can never make a bad time valid.
   * Throws on a time ahead of ours, which would lock out later, correct documents.
   */
  protected receive(generatedAt: string, now: number): number | null {
    const time = Date.parse(generatedAt);
    if (time <= this.highWater) return null;
    const received = this.firstSeen.get(String(time)) ?? now;
    this.firstSeen.set(String(time), received);
    if (time > received + MAX_CLOCK_SKEW_MS) throw new UnusablePayload("document is from the future");
    return received;
  }

  protected accept(generatedAt: string, received: number, rejected: number): true {
    this.highWater = Date.parse(generatedAt);
    this.generatedAt = new Date(Math.min(this.highWater, received)).toISOString();
    this.rejected = rejected;
    return true;
  }
}

/** The public id of a row we could not read, or null when even the id is unusable. */
function idOf(raw: unknown): string | null {
  const id = Id.safeParse((raw as { id?: unknown } | null)?.id);
  return id.success ? publicId(id.data) : null;
}

/**
 * Remembers the last known state between polls. When a source fails or forgets
 * a system, the system stays on the map and ages into "unknown".
 */
export class SnapshotKeeper extends Keeper {
  audit: ReturnType<typeof readRatings>;
  supplies: ReturnType<typeof readSupplies>;
  qm: ReturnType<typeof readQm>;
  history: ReturnType<typeof readHistory> = null;
  backups: ReturnType<typeof readBackups> = null;
  storage: ReturnType<typeof readStorage> = {};
  weekly: ReturnType<typeof readWeek>;
  private lastAudit = -Infinity;
  private retired = new Set<string>();
  private nodes = new Map<string, { node: SourceNode; misses: number }>();
  private links: SourceLink[] = [];
  /** null: this source does not send it. */
  activity: { sights: Sight[] | null; events: ActionEvent[]; rejected: number } = { sights: null, events: [], rejected: 0 };
  /** Observations refused for a future time. A later document may repeat one, but it stays refused. */
  private refused = new Recent<true>();

  /** Throws when nothing in the document can be used. The previous state then stays. */
  ingest(payload: unknown, now = Date.now()): boolean {
    const envelope = SnapshotEnvelope.parse(payload);
    const received = this.receive(envelope.generatedAt, now);
    if (received === null) return false;
    // Nothing can be observed after the document that reports it was made.
    const latest = Math.min(Date.parse(envelope.generatedAt), received);

    const valid = new Map<string, SourceNode>();
    /** Mentioned in this snapshot, readable or not. An unreadable row is not a removal. */
    const present = new Set<string>();
    let everyRowNamed = true;
    let rejected = 0;
    for (const raw of envelope.nodes) {
      const parsed = SourceNode.safeParse(raw);
      const id = idOf(raw);
      if (id) present.add(id);
      else everyRowNamed = false;
      if (!parsed.success || !id || valid.has(id) || !this.isPlausible(id, parsed.data.observedAt, latest)) {
        rejected++;
        continue;
      }
      // A clock slightly ahead is tolerated, but must not make the data look fresh for longer.
      const observedAt = new Date(Math.min(Date.parse(parsed.data.observedAt), latest)).toISOString();
      const prior = this.nodes.get(id)?.node;
      const row = parsed.data;
      if (id === "omnigraph/graph/brain") {
        valid.set(id, SourceNode.parse({ id, parentId: "omnigraph", kind: "store", label: "brain", state: row.state, observedAt }));
        continue;
      }
      // Older collectors only sent the name prefix. A real blocked state still wins.
      if (row.kind === "agent" && (row.archived || /^\[archived\]/i.test(row.label))) {
        row.archived = true;
        if (row.state !== "blocked") {
          row.state = "stopped";
          row.active = false;
          row.catalogOnly = false;
        }
      }
      if (row.codingAccess) {
        const a = row.codingAccess;
        row.codingAccess = { ...a, mcp: a.mcp?.map(scrub), skills: a.skills?.map(scrub) };
      }
      // A site may be updated before its collector. Only the old, exact client ID proves this alias.
      if (row.kind === "agent" && row.factory === "codeden" && !row.gatewayName && !row.gatewayAmbiguous && id.startsWith("client/")) {
        const slug = id.slice(7).toLowerCase();
        const type = CODEDEN_GATEWAYS.get(slug);
        if (type) {
          row.gatewayName = slug;
          row.codingType ??= type;
          if (!row.machine) { row.machine = "CODE-FACTORY"; row.machineByFactory = true; }
        }
      }
      if (row.factory === "unassigned" && row.kind === "system") row.label = "Кодери по машини";
      if (isCore(id)) {
        row.garageId = undefined;
        row.factory = undefined;
        if (row.state === "stopped") {
          row.active = false;
          if (!isOperator(id)) {
            row.state = "blocked";
            row.independentFault = true;
            row.blockedReason = "Системата е спряна.";
          }
        }
      }
      const start = row.stoppedSince;
      const stoppedSince = parsed.data.state !== "stopped" ? undefined
        : start && Date.parse(start) <= Date.parse(observedAt) ? start
        : prior?.state === "stopped" ? prior.stoppedSince ?? prior.observedAt : observedAt;
      const problem = parsed.data.problemSince;
      const hasProblem = parsed.data.state === "blocked" || (parsed.data.state === "ok" && parsed.data.issues > 0);
      const problemSince = !hasProblem ? undefined
        : problem && Date.parse(problem) <= Date.parse(observedAt) ? problem
        : parsed.data.state === "ok" ? (prior?.state === "ok" && prior.problemSince) || observedAt
        : prior?.state === "blocked" ? prior.problemSince ?? prior.observedAt : observedAt;
      valid.set(id, scrubDeep({ ...parsed.data, observedAt, stoppedSince, problemSince }));
    }
    if (envelope.nodes.length > 0 && valid.size === 0) throw new UnusablePayload("no readable nodes");

    for (const id of envelope.removed ?? []) {
      const safe = publicId(id);
      if (isCore(safe)) {
        const prior = this.nodes.get(safe)?.node;
        const at = new Date(latest).toISOString();
        valid.set(safe, SourceNode.parse({ id: safe, kind: "system", state: "blocked", observedAt: at, independentFault: true,
          problemSince: prior?.state === "blocked" ? prior.problemSince : at, blockedReason: "Системата е премахната от източника." }));
        present.add(safe);
        continue;
      }
      if (present.has(safe)) continue;
      this.nodes.delete(safe);
      if (isPillar(safe)) this.retired.add(safe);
    }
    for (const [id, node] of valid) {
      this.retired.delete(id);
      this.nodes.set(id, { node, misses: 0 });
    }
    for (const [id, entry] of this.nodes) {
      if (present.has(id)) entry.misses = 0;
      // With a nameless row in the list, anything "missing" may be that row.
      else if (everyRowNamed) entry.misses++;
      // Known pillars never vanish: they keep their last report and its age.
      if (!isPillar(id) && (entry.misses >= MISSES_BEFORE_REMOVAL ||
        (entry.node.state === "stopped" && entry.misses && !rejected))) this.nodes.delete(id);
    }

    this.links = [];
    for (const raw of envelope.links) {
      const parsed = SourceLink.safeParse(raw);
      if (parsed.success) this.links.push(scrubDeep(parsed.data));
      else rejected++;
    }
    this.backups = readBackups(envelope.backups, latest);
    this.storage = readStorage(envelope.storage, latest, valid);
    this.history = readHistory(envelope.history, latest);
    this.supplies = readSupplies(envelope.supplies, latest);
    this.qm = readQm(envelope.qm, latest);
    this.weekly = readWeek(envelope.weekly, latest);
    const audit = readRatings(envelope.audit, latest);
    this.audit = audit && Date.parse(audit.auditedAt) < this.lastAudit ? null : audit;
    if (this.audit) this.lastAudit = Date.parse(this.audit.auditedAt);
    this.activity = readActivity(envelope.sights, envelope.events ?? [], latest);
    return this.accept(envelope.generatedAt, received, rejected);
  }

  private isPlausible(id: string, observedAt: string, latest: number): boolean {
    const time = Date.parse(observedAt);
    const key = `${time} ${id}`;
    if (time <= latest + MAX_CLOCK_SKEW_MS && !this.refused.get(key)) return true;
    this.refused.set(key, true);
    return false;
  }

  view(): { nodes: NodeView[]; links: SourceLink[] } {
    const reported = new Map([...this.nodes].map(([id, entry]) => [id, entry.node]));
    const pillars = PILLAR_IDS.filter((id) => !this.retired.has(id)).map((id): NodeView => {
      const node = reported.get(id);
      const known = PILLARS[id];
      if (node) return { ...node, parentId: null, kind: "system", label: known.label, about: known.about };
      return {
        id, parentId: null, kind: "system", label: known.label, about: known.about,
        state: "ok", observedAt: null, active: false, issues: 0,
      };
    });
    const others = [...reported.values()]
      .filter((n) => !isPillar(n.id))
      .map((n): NodeView => ({ ...n, parentId: this.safeParent(n, reported) }));

    const connected = new Set(this.links.filter((l) => l.from === "archestra").map((l) => l.to));
    const all = [...pillars, ...others];
    // A child app, stopped worker or disconnected inventory entry is never a garage entry.
    const owners = new Set(all.filter((n) => n.garageId === n.id && n.state === "stopped" && n.power !== "running" &&
      !isCore(n.id) && n.id !== "vault" && n.factory !== "unassigned" && n.kind !== "agent" &&
      (n.parentId === null && connected.has(n.id) || n.kind === "mcp" && n.parentId === "archestra" ||
        n.kind === "host" && n.parentId === "factory/unassigned" && connected.has(n.parentId))).map((n) => n.id));
    for (const n of all) if (n.garageId && !owners.has(n.garageId)) n.garageId = undefined;
    const parentOf = new Map(all.map((n) => [n.id, n.parentId]));
    const underVault = (id: string): boolean => {
      const parent = parentOf.get(id);
      return parent ? parent === "vault" || underVault(parent) : false;
    };
    // The map and chat never receive vault entries. The authenticated storage detail has its own allowlist.
    const nodes = all.filter((n) => !underVault(n.id)).map((n) => (n.id === "vault" ? vaultView(n) : n));
    const ids = new Set(nodes.map((n) => n.id));
    return { nodes, links: this.links.filter((l) => ids.has(l.from) && ids.has(l.to) && l.from !== l.to) };
  }

  /** An unknown parent or a loop would hide the node, so it moves to the top level instead. */
  private safeParent(node: SourceNode, all: Map<string, SourceNode>): string | null {
    const visited = new Set([node.id]);
    let parent = node.parentId;
    while (parent !== null && !isPillar(parent)) {
      if (visited.has(parent)) return null;
      visited.add(parent);
      const next = all.get(parent);
      if (!next) return parent === node.parentId ? null : node.parentId;
      parent = next.parentId;
    }
    return node.parentId;
  }
}

const OBSERVATION: Record<ActionEvent["result"], ProblemStatus> = {
  allowed: "success", failed: "error", suspicious: "suspicious", blocked: "blocked", unclear: "unknown",
};

/** Counted apart from the map: an unreadable line in the log is no reason to doubt the systems. */
function readActivity(sights: unknown[] | undefined, rows: unknown[], latest: number): SnapshotKeeper["activity"] {
  if (!sights) return { sights: null, events: [], rejected: 0 };
  let rejected = 0;
  const read = <T extends object>(list: unknown[], schema: { safeParse(v: unknown): { success: true; data: T } | { success: false } }) =>
    list.flatMap((raw) => {
      const parsed = schema.safeParse(raw);
      if (parsed.success) return [scrubDeep(parsed.data)];
      rejected++;
      return [];
    });
  const seen = read<Sight>(sights, Sight);
  const events = new Map<string, ActionEvent | null>();
  for (const e of read<ActionEvent>(rows, ActionEvent)) {
    if (Date.parse(e.at) > latest + MAX_CLOCK_SKEW_MS) { rejected++; continue; }
    const before = events.get(e.id);
    if (before !== undefined && JSON.stringify(before) !== JSON.stringify(e)) {
      rejected++; events.set(e.id, null);
    } else events.set(e.id, e);
  }
  return {
    sights: seen,
    events: [...events.values()].flatMap((e) => e ? [{ ...e, status: OBSERVATION[e.result] }] : [])
      .sort((a, b) => Date.parse(b.at) - Date.parse(a.at)),
    rejected,
  };
}

function vaultView(node: NodeView): NodeView {
  return {
    id: node.id, parentId: null, kind: node.kind, label: node.label, about: node.about,
    state: node.state, observedAt: node.observedAt, active: false, issues: 0,
    stats: node.stats?.filter(s => s.label === "Ключове в сейфа" && /^\d{1,10}$/.test(s.value)).slice(0, 1),
    problemSince: node.problemSince,
    // Health metadata only. Never disclose an entry name or an arbitrary identifier from the vault.
    blockedBy: node.blockedBy && isPillar(node.blockedBy) ? node.blockedBy : undefined,
  };
}

/** The last usable list of messages. Only a newer, readable list may replace it, even with an empty one. */
export class FeedKeeper extends Keeper {
  work: Work = null;
  items: FeedItem[] = [];

  ingest(payload: unknown, now = Date.now()): boolean {
    const envelope = FeedEnvelope.parse(payload);
    const received = this.receive(envelope.generatedAt, now);
    if (received === null) return false;

    const previous = new Map(this.items.map((item) => [item.id, item]));
    const next = new Map<string, FeedItem>();
    const kept = new Map<string, FeedItem>();
    let rejected = 0;
    for (const raw of envelope.items) {
      const parsed = FeedItem.safeParse(raw);
      const id = idOf(raw);
      if (parsed.success && id && !next.has(id)) {
        next.set(id, scrubDeep(parsed.data));
        continue;
      }
      rejected++;
      // Still listed, but unreadable this time: show the last version we could read.
      const last = id && previous.get(id);
      if (last) kept.set(last.id, last);
    }
    if (envelope.items.length > 0 && next.size === 0) throw new UnusablePayload("no readable messages");

    this.work = readWork(envelope.work, Math.min(received, Date.parse(envelope.generatedAt)));
    this.items = [...new Map([...kept, ...next]).values()].sort(
      (a, b) => Date.parse(b.occurredAt) - Date.parse(a.occurredAt),
    );
    return this.accept(envelope.generatedAt, received, rejected);
  }
}
