import type { Target } from "./config.mts";
import { ReadError, getJson } from "./http.mts";

const object = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const rowsOf = (v: unknown) => (object(v) && Array.isArray(v.data) ? v.data.filter(object) : null);
const EVERY_MS = 30 * 60 * 1000;

export type MachineState = "ok" | "partial" | "off" | "denied" | "unreachable" | "unreadable";
interface Machine { nodeId: string; kind: "machine"; at: string; where: string; sizeBytes?: number; checkedAt: string; source: string }

/** The newest "Backup machine" of each guest that belongs to a system, from every backup storage of Proxmox. Names and sizes only. */
export function machineBackups(target: Target | undefined, guests: ReadonlyMap<number, string[]>) {
  let next = 0;
  let last: { state: MachineState; rows: Machine[] } = { state: "off", rows: [] };
  return async (now: number): Promise<typeof last> => {
    if (!target || guests.size === 0 || now < next) return last;
    next = now + EVERY_MS;
    const get = (path: string) => getJson(`${target.url}/api2/json${path}`, { Authorization: `PVEAPIToken=${target.key}` });
    try {
      const all = rowsOf(await get("/cluster/resources?type=storage"));
      if (!all) throw new ReadError("unreadable", "storages have another shape");
      const seen = new Set<string>();
      const stores = all.filter((s) => {
        // A shared storage is listed under every machine. It is one place.
        const key = s.shared ? String(s.storage) : `${s.node}/${s.storage}`;
        if (!String(s.content ?? "").split(",").includes("backup") || s.status === "unavailable" || seen.has(key)) return false;
        seen.add(key);
        return true;
      });
      const checkedAt = new Date(now).toISOString();
      const lists = await Promise.allSettled(stores.map(async (s) => {
        const found = rowsOf(await get(`/nodes/${encodeURIComponent(String(s.node))}/storage/${encodeURIComponent(String(s.storage))}/content?content=backup`));
        if (!found) throw new ReadError("unreadable", "backups have another shape");
        return found.map((b) => ({ ...b, where: String(s.storage) }) as Record<string, unknown> & { where: string });
      }));
      const newest = new Map<number, Record<string, unknown> & { where: string }>();
      for (const b of lists.flatMap((l) => (l.status === "fulfilled" ? l.value : []))) {
        const id = Number(b.vmid);
        if (guests.has(id) && typeof b.ctime === "number" && b.ctime > Number(newest.get(id)?.ctime ?? 0)) newest.set(id, b);
      }
      // A storage that cannot be read may hold the newest one, or the only one. So "none" is then not a finding.
      const whole = stores.length > 0 && lists.every((l) => l.status === "fulfilled");
      const rows = [...newest].flatMap(([id, b]) => guests.get(id)!.map((nodeId): Machine => ({
        nodeId, kind: "machine", at: new Date(Number(b.ctime) * 1000).toISOString(), where: `Proxmox, ${b.where}`.slice(0, 80),
        sizeBytes: typeof b.size === "number" ? b.size : undefined, checkedAt, source: "Proxmox",
      })));
      last = { state: whole ? "ok" : "partial", rows };
    } catch (error) {
      // What was read before keeps its real date.
      last = { state: error instanceof ReadError ? error.trouble : "unreadable", rows: last.rows };
      next = now + 5 * 60 * 1000;
    }
    return last;
  };
}
