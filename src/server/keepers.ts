import {
  FeedEnvelope,
  FeedItem,
  Id,
  type NodeView,
  SnapshotEnvelope,
  SourceLink,
  SourceNode,
} from "@/lib/contract";
import { PILLARS, PILLAR_IDS, isPillar } from "@/lib/pillars";
import { MAX_CLOCK_SKEW_MS } from "@/lib/state";
import { publicId, scrubDeep } from "./scrub";

/** A missing system is dropped only after this many good snapshots in a row without it. */
export const MISSES_BEFORE_REMOVAL = 3;

/** The source answered, but nothing in the answer can be used. */
export class UnusablePayload extends Error {
  override name = "UnusablePayload";
}

/** Remembers which document was accepted last. Older, repeated and future ones change nothing. */
abstract class Keeper {
  private highWater = -Infinity;
  /** When the accepted document was made. Not when we last asked for it. */
  generatedAt: string | null = null;
  /** Rows of the accepted document that could not be read. */
  rejected = 0;

  abstract ingest(payload: unknown, now?: number): void;

  /** false: already seen. Throws on a time ahead of ours, which would lock out later, correct documents. */
  protected isNew(generatedAt: string, now: number): boolean {
    const time = Date.parse(generatedAt);
    if (time > now + MAX_CLOCK_SKEW_MS) throw new UnusablePayload("document is from the future");
    return time > this.highWater;
  }

  protected accept(generatedAt: string, now: number, rejected: number): void {
    this.highWater = Date.parse(generatedAt);
    this.generatedAt = new Date(Math.min(this.highWater, now)).toISOString();
    this.rejected = rejected;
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
  private nodes = new Map<string, { node: SourceNode; misses: number }>();
  private links: SourceLink[] = [];

  /** Throws when nothing in the document can be used. The previous state then stays. */
  ingest(payload: unknown, now = Date.now()): void {
    const envelope = SnapshotEnvelope.parse(payload);
    if (!this.isNew(envelope.generatedAt, now)) return;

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
      if (!parsed.success || !id || valid.has(id) || Date.parse(parsed.data.observedAt) > now + MAX_CLOCK_SKEW_MS) {
        rejected++;
        continue;
      }
      // A clock slightly ahead is tolerated, but must not make the data look fresh for longer.
      const observedAt = new Date(Math.min(Date.parse(parsed.data.observedAt), now)).toISOString();
      valid.set(id, scrubDeep({ ...parsed.data, observedAt }));
    }
    if (envelope.nodes.length > 0 && valid.size === 0) throw new UnusablePayload("no readable nodes");

    for (const [id, node] of valid) this.nodes.set(id, { node, misses: 0 });
    for (const [id, entry] of this.nodes) {
      if (present.has(id)) entry.misses = 0;
      // With a nameless row in the list, anything "missing" may be that row.
      else if (everyRowNamed) entry.misses++;
      // Known pillars never vanish: they keep their last report and its age.
      if (entry.misses >= MISSES_BEFORE_REMOVAL && !isPillar(id)) this.nodes.delete(id);
    }

    this.links = [];
    for (const raw of envelope.links) {
      const parsed = SourceLink.safeParse(raw);
      if (parsed.success) this.links.push(scrubDeep(parsed.data));
      else rejected++;
    }
    this.accept(envelope.generatedAt, now, rejected);
  }

  view(): { nodes: NodeView[]; links: SourceLink[] } {
    const reported = new Map([...this.nodes].map(([id, entry]) => [id, entry.node]));
    const pillars = PILLAR_IDS.map((id): NodeView => {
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

    const all = [...pillars, ...others];
    const parentOf = new Map(all.map((n) => [n.id, n.parentId]));
    const underVault = (id: string): boolean => {
      const parent = parentOf.get(id);
      return parent ? parent === "vault" || underVault(parent) : false;
    };
    // The vault shows health only. Not even the names of its entries leave the server.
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

function vaultView(node: NodeView): NodeView {
  return {
    id: node.id, parentId: null, kind: node.kind, label: node.label, about: node.about,
    state: node.state, observedAt: node.observedAt, active: false, issues: 0,
  };
}

/** The last usable list of messages. Only a newer, readable list may replace it, even with an empty one. */
export class FeedKeeper extends Keeper {
  items: FeedItem[] = [];

  ingest(payload: unknown, now = Date.now()): void {
    const envelope = FeedEnvelope.parse(payload);
    if (!this.isNew(envelope.generatedAt, now)) return;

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

    this.items = [...new Map([...kept, ...next]).values()].sort(
      (a, b) => Date.parse(b.occurredAt) - Date.parse(a.occurredAt),
    );
    this.accept(envelope.generatedAt, now, rejected);
  }
}
