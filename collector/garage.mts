import { createHash } from "node:crypto";
import { CORE_IDS, PILLARS, isCore, isOperator, isPillar } from "../src/lib/pillars.ts";
import type { Item, Link, Row } from "./readers.mts";

const MARSHAL = "factory/marshal";
const MARSHAL_LXC = 118;
export interface Guest { id: number; kind?: "lxc" | "qemu"; name: string; state?: "running" | "stopped"; hostUnconfirmed?: boolean }
type Seen = Row & { observedAt: string };
type Sample = { id: number; at: string; state: "running" | "stopped" };
interface Location { sample?: Sample; since?: string; owner?: string }
export interface GarageMemory { locations: [string, Location][]; alerts: Item[] }

/** No fuzzy/substring VM matches. An explicit but missing or ambiguous binding cannot fall back to a different machine. */
function lookup(guests: Guest[], bindings: Map<number, string[]>) {
  const byName = Map.groupBy(guests, (g) => g.name.trim().toLowerCase());
  const byId = Map.groupBy(guests, (g) => g.id);
  const assigned = Map.groupBy([...bindings].flatMap(([id, names]) => names.map((name) => ({ id, name }))), (r) => r.name);
  const resolve = (possible: Guest[], missing: "name" | "binding") => {
    if (possible.length !== 1) return { gap: possible.length ? "ambiguous" as const : missing };
    const guest = possible[0]!;
    return { guest, gap: guest.state ? undefined : guest.hostUnconfirmed ? "host" as const : "state" as const };
  };
  return (row: Row): { guest?: Guest; gap?: Row["powerGap"] } => {
    const id = row.id;
    const name = isPillar(id) ? PILLARS[id].label : row.label;
    const exact = assigned.get(id) ?? (id.startsWith("client/") || id.startsWith("factory/") ? assigned.get(id.split("/")[1]!) : undefined);
    if (exact) {
      return exact.length === 1 ? resolve(byId.get(exact[0]!.id) ?? [], "binding") : { gap: "ambiguous" };
    }
    // Explicit operator assignments win. The registered container is not identified by its mutable host name.
    if (id === MARSHAL && byId.has(MARSHAL_LXC) && !bindings.has(MARSHAL_LXC)) {
      const hosts = byId.get(MARSHAL_LXC)!;
      return hosts.length === 1 && hosts[0]!.kind === "lxc" ? resolve(hosts, "binding") : { gap: "binding" };
    }
    const alias = id === "factory/codeden" ? "CODE-FACTORY" : id === "factory/marshal" ? "marshal" : undefined;
    const names = new Set([name, alias].flatMap((s) => s ? [s.trim().toLowerCase()] : []));
    const possible = [...names].flatMap((s) => byName.get(s) ?? []);
    return resolve(possible, "name");
  };
}

function stopped(row: Seen, since: string, at: string): Seen {
  return { ...row, state: "stopped", power: "stopped", observedAt: at, active: false, busy: undefined, issues: 0,
    stoppedSince: since, problemSince: undefined, blockedBy: undefined, blockedReason: undefined };
}

/** One writer: only a new collector cycle can advance a transition, never browser refreshes or cached Proxmox rows. */
export class GarageRouting {
  private locations = new Map<string, Location>();
  alerts: Item[] = [];

  project(rows: Map<string, Seen>, connections: Link[], guests: Guest[] | undefined, bindings: Map<number, string[]>, now: string, freshLinks?: Set<string>) {
    const match = lookup(guests ?? [], bindings);
    const links = new Set(connections.map((l) => l.to));
    const attached = new Map(connections.filter((l) => l.from.startsWith("archestra/mcp/")).map((l) => [l.from, l.to]));
    const next = new Map<string, Location>();
    // A machine-off reading is direct evidence, not a cascade, and cannot be hidden by COLLECTOR_QUIET.
    for (const id of CORE_IDS) {
      const row = rows.get(id);
      const { guest } = match(row ?? { id, state: "ok" });
      if (guest?.state !== "stopped" && row?.state !== "stopped") continue;
      const base = row ?? { id, kind: "system", state: "ok", observedAt: now };
      // A cached service row is not a fresh power reading. Keep a continuous operator outage across polls,
      // but never carry its start across a new machine, a missing sample or an intervening start.
      const at = guest?.state === "stopped" ? now : base.observedAt;
      let since = base.stoppedSince ?? at;
      if (isOperator(id) && guest?.state === "stopped") {
        const prior = this.locations.get(id);
        const sample = prior?.sample;
        const elapsed = sample && Date.parse(now) - Date.parse(sample.at);
        if (sample?.id === guest.id && elapsed !== undefined && elapsed >= 0 && elapsed <= 90_000) since = prior?.since ?? since;
        next.set(id, { sample: { id: guest.id, at: now, state: "stopped" }, since });
      }
      const off = stopped(base, since, at);
      rows.set(id, isOperator(id) ? off : { ...off, state: "blocked", stoppedSince: undefined, independentFault: true,
        blockedReason: "Машината е изключена." });
    }
    // A linked TrueForge can exist without a direct TrueForge API target.
    if (links.has("trueforge") && !rows.has("trueforge")) rows.set("trueforge", { id: "trueforge", kind: "system", state: "ok", observedAt: now });

    // An empty roster is not evidence that the factory disappeared. With no active gateway this
    // known station stays on the map, never a garage entry, a fictitious link or a running worker.
    if (!links.has(MARSHAL)) {
      const prior = rows.get(MARSHAL);
      const station = { id: MARSHAL, label: "Kokimoto Factory", factory: "marshal" as const, kind: "system" as const, state: "ok" as const };
      const host = match(station).guest;
      if (prior || host || rows.has("factory/codeden")) {
        const power = host?.state ?? "unknown";
        rows.set(MARSHAL, { ...station, state: power === "stopped" ? "stopped" : "ok", power, active: false,
          observedAt: now, unproven: power === "unknown",
          about: `${host?.kind === "lxc" ? `Proxmox · LXC ${host.id}. ` : ""}Няма потвърдена активна MCP връзка.` });
      }
    }

    const owners = new Map<number, string>();
    const candidates = [...rows.values()].filter((n) => !isCore(n.id) && n.id !== "vault" && n.factory !== "unassigned" &&
      ((!n.parentId && links.has(n.id)) || (n.parentId === "archestra" && n.kind === "mcp" && !attached.has(n.id))));
    // Workers remain children of a single icon. Only an actually parked VM needs a separate detail row.
    const machineFor = new Map<string, string>();
    const machines = new Map<string, Seen>();
    for (const n of rows.values()) if (n.factory === "unassigned" && n.machine && n.gatewayKey && n.parentId && links.has(n.parentId)) {
      const id = `machine/${n.machine.toLowerCase()}`;
      machineFor.set(n.id, id);
      if (!machines.has(id)) machines.set(id, { id, kind: "host", label: n.machine, parentId: n.parentId, state: "ok", observedAt: n.observedAt });
    }
    candidates.push(...machines.values());
    // A co-located MCP belongs to its system. A factory always represents the whole machine.
    const rank = (n: Row) => n.factory ? 0 : n.kind === "mcp" ? 2 : 1;
    for (const row of candidates.sort((a, b) => rank(a) - rank(b) || a.id.localeCompare(b.id))) {
      const host = machines.has(row.id);
      const linked = !freshLinks || freshLinks.has(host ? row.parentId! : row.id);
      const { guest, gap } = !linked ? { gap: "link" as const } : !guests ? { gap: "source" as const } : match(row);
      const previous = this.locations.get(row.id);
      const sample: Sample | undefined = guest?.state ? { id: guest.id, state: guest.state, at: now } : undefined;
      const last = previous?.sample;
      const elapsed = last ? Date.parse(now) - Date.parse(last.at) : Infinity;
      const pair = sample && last && last.id === sample.id && last.state === sample.state && elapsed > 0 && elapsed <= 90_000;
      let since = previous?.since;
      if (pair && sample.state === "running") since = undefined;
      if (pair && sample.state === "stopped") since ??= last.at;
      const priorOwner = previous?.owner && next.get(previous.owner)?.since ? previous.owner : undefined;
      const owner = since ? (guest && owners.get(guest.id)) ?? (sample ? undefined : priorOwner) ?? row.id : undefined;
      if (guest && owner) owners.set(guest.id, owner);
      next.set(row.id, { sample, since, owner });
      if (since && owner) {
        if (!previous?.since && owner === row.id) this.notify(row, now);
        const parked = stopped(row, since, now);
        rows.set(row.id, { ...parked, garageId: owner, power: sample?.state === "stopped" ? "stopped" : "unknown",
          powerGap: sample?.state === "running" ? "confirm_start" : gap });
      } else if (!host && (guest || previous?.sample || row.kind !== "mcp")) {
        // Registration is not health. A real fault remains red while the VM status is uncertain.
        const power = sample?.state === "running" ? "running" : "unknown";
        rows.set(row.id, { ...row, power, powerGap: sample?.state === "stopped" ? "confirm_stop" : gap, unproven: row.unproven || power === "unknown" });
      }
    }
    this.locations = next;
    for (const row of rows.values()) {
      const parent = rows.get(machineFor.get(row.id) ?? attached.get(row.id) ?? row.parentId ?? "");
      if (parent?.garageId) rows.set(row.id, { ...stopped(row, parent.stoppedSince!, now), garageId: parent.garageId, power: parent.power, powerGap: parent.powerGap });
    }
  }

  private notify(row: Row, now: string) {
    const name = isPillar(row.id) ? PILLARS[row.id].label : row.label;
    const key = createHash("sha256").update(row.id).digest("hex").slice(0, 16);
    this.alerts.unshift({ id: `garage/${key}/${Date.parse(now)}`, nodeId: row.id, channel: "alerts", level: "attention",
      source: "Събирач", title: `${name}: в гаража`, body: "Proxmox отчете изключена машина при две поредни проверки.", occurredAt: now });
    this.alerts.length = Math.min(this.alerts.length, 100);
  }

  get saved(): GarageMemory { return { locations: [...this.locations], alerts: this.alerts }; }
  restore(saved?: GarageMemory) {
    this.locations = new Map(saved?.locations);
    this.alerts = saved?.alerts ?? [];
  }
}
