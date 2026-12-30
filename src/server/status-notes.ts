import { wayBack, type Backups } from "@/lib/backups";
import type { DataMode, NodeView, SourceHealth } from "@/lib/contract";
import { catalogueNote } from "@/lib/service-notes";
import { buildTree, descendants, isStale, stateOf } from "@/lib/state";
import type { StorageSnapshot } from "@/lib/storage";
import { storageView } from "./storage";

function routerNote(router: NodeView, parts: NodeView[], now: number) {
  // Some snapshots report totals; the basic collector only lists models. A list is not a probe.
  const notes = (router.stats ?? []).filter(({ label, value }) =>
    /грешк|неуспешн|недостъп|изключен|отказ|не отговар|errors?|unavailable|disabled/iu.test(label) && /^[1-9]\d*(?:\s|\/|$)/u.test(value));
  const warnings = notes.map(({ label, value }) => `${label}: ${value}.`);
  if (router.issues && !notes.some(s => /грешк|errors?/iu.test(s.label))) warnings.push(`Отчетени грешки: ${router.issues}.`);
  const providers = parts.filter(n => n.id.startsWith("ninerouter/provider/"));
  const unavailable = providers.filter(n => stateOf(n, now) === "blocked").length;
  const stopped = providers.filter(n => stateOf(n, now) === "stopped").length;
  if (unavailable && !notes.some(s => /недостъп|unavailable/iu.test(s.label))) warnings.push(`Доставчици с проблем: ${unavailable}.`);
  if (stopped && !notes.some(s => /изключен|disabled/iu.test(s.label))) warnings.push(`Спрени доставчици: ${stopped}.`);
  return warnings.join(" ");
}

function hubBackupWarning(backups: Backups | null) {
  const { answer, text } = wayBack("archestra", backups);
  // Untested is accepted, not tested. Age and uncertain coverage are facts in the backup panel.
  // A real failed restore or a confirmed missing backup is still a warning.
  return answer === "failed" || answer === "none" ? `${text}.` : undefined;
}

/** Read only the validated snapshot already used for the panels. Never turn a warning into a new incident. */
export function withStatusNotes(nodes: NodeView[], storage: StorageSnapshot, backups: Backups | null,
  mode: DataMode, source: SourceHealth, now: number): NodeView[] {
  if (source.state !== "ok" || !source.generatedAt || isStale(source.generatedAt, now)) return nodes;
  const tree = buildTree(nodes);
  return nodes.map(node => {
    if (node.parentId !== null || stateOf(node, now) !== "ok") return node;
    let advisory: string | undefined;
    if (node.id === "archestra") advisory = hubBackupWarning(backups);
    else if (node.id === "ninerouter") advisory = routerNote(node, descendants(tree, node.id), now);
    else if (["brain", "omnigraph", "register", "corpus", "coolify"].includes(node.id))
      advisory = catalogueNote(node.id, storageView(storage, node.id, mode, source, now), now);
    return advisory ? { ...node, advisory } : node;
  });
}
