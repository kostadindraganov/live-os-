/** Both the live state and the historical transition need the graph as it was at observation time. */
interface Fault { id: string; kind?: string; parentId?: string | null; independentFault?: boolean; blockedBy?: string }
const parent = (n: Fault) => n.independentFault ? undefined : n.blockedBy ?? (n.kind === "mcp" && n.parentId === "archestra" ? "archestra" : undefined);
export function dependency<T extends Fault>(node: T, failed: Map<string, T>): T[] {
  const seen = new Set([node.id]);
  const path: T[] = [];
  let current = parent(node);
  while (current) {
    if (seen.has(current) || seen.size > 32) return [];
    const next = failed.get(current);
    if (!next) break;
    seen.add(next.id);
    path.push(next);
    current = parent(next);
  }
  return path;
}
