import {
  type NodeView,
  SnapshotEnvelope,
  SourceLink,
  SourceNode,
} from "@/lib/contract";
import { PILLARS, PILLAR_IDS, isPillar } from "@/lib/pillars";
import { scrubDeep } from "./scrub";

/** A missing system is dropped only after this many good snapshots in a row without it. */
export const MISSES_BEFORE_REMOVAL = 3;

/**
 * Remembers the last known state between polls. When a source fails or forgets
 * a system, the system stays on the map and ages into "unknown".
 */
export class SnapshotKeeper {
  private nodes = new Map<string, { node: SourceNode; misses: number }>();
  private links: SourceLink[] = [];
  private generatedAt = -Infinity;

  /** Throws when the envelope is wrong. Returns how many rows were refused. */
  ingest(payload: unknown): number {
    const envelope = SnapshotEnvelope.parse(payload);
    const generatedAt = Date.parse(envelope.generatedAt);
    if (generatedAt <= this.generatedAt) return 0;

    let rejected = 0;
    const seen = new Set<string>();
    for (const raw of envelope.nodes) {
      const parsed = SourceNode.safeParse(raw);
      if (!parsed.success || seen.has(parsed.data.id)) {
        rejected++;
        continue;
      }
      seen.add(parsed.data.id);
      this.nodes.set(parsed.data.id, { node: scrubDeep(parsed.data), misses: 0 });
    }
    for (const [id, entry] of this.nodes) {
      if (seen.has(id)) continue;
      entry.misses++;
      // Known pillars never vanish: they keep their last report and its age.
      if (entry.misses >= MISSES_BEFORE_REMOVAL && !isPillar(id)) this.nodes.delete(id);
    }

    this.links = [];
    for (const raw of envelope.links) {
      const parsed = SourceLink.safeParse(raw);
      if (parsed.success) this.links.push(parsed.data);
      else rejected++;
    }
    this.generatedAt = generatedAt;
    return rejected;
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
