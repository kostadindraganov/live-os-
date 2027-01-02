import { isCore } from "../src/lib/pillars.ts";
import { CodingGrants, recordCalls } from "./coding-access.mts";
import { GarageRouting, type GarageMemory, type Guest } from "./garage.mts";
import { machineBackups } from "./backups.mts";
import { STORAGE_ROOTS, type StorageSnapshot } from "../src/lib/storage.ts";
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { OmniGraphMeter, type GraphMemory } from "./omnigraph.mts";
import { History, type HistoryMemory } from "./history.mts";
import { type Change, Changes, type ChangesMemory } from "./changes.mts";
import { readAudit, readAuditGateway } from "./audit.mts";
import { Certificates, readFacts } from "./facts.mts";
import { readBoard, readBoardGateway, type WorkSource } from "./work.mts";
import { AnswerChecks, type AnswerMemory } from "./answers.mts";
import { readReports } from "./reports.mts";
import type { Config, TargetName } from "./config.mts";
import { ReadError, type Trouble } from "./http.mts";
import {
  type Act, type Item, type Link, type LogScope, type Reading, type Row, archestraActions, archestraAgents, archestraGuardrails,
  archestraLimits, archestraLogScopes, archestraMcp, archestraSkills, archestraUsage, calledByUs, coolify, coolifyDeploys, ninerouter, notify, pillars, proxmox, trueforge,
} from "./readers.mts";
import { type Show, timers } from "./timers.mts";

export const POLL_MS = 60_000;
/** One missed answer is not an alarm. Three in a row, about 3 minutes, are. */
export const FAILS = 3;

type Seen = Row & { observedAt: string };
interface Memory {
  rows: Seen[];
  removed?: string[];
  links: Link[];
  items: Item[];
  requests?: Reading["requests"];
  work?: WorkSource;
  acts?: Act[];
  days?: Reading["days"];
  usageGap?: Reading["usageGap"];
  facts?: Reading["facts"];
  own?: boolean;
  /** Calls that were not there at the look before. */
  news?: Act[];
  logScope?: LogScope;
  /** The last time it was read. null: never. */
  readAt: string | null;
  fails: number;
  trouble: Trouble | null;
  failingSince: string | null;
}
/** "local" is this machine itself. It always answers, so it proves nothing about the network. */
interface Source {
  name: string; target: TargetName | "local"; system: string; label: string; read: () => Promise<Reading>;
  /** A part that needs a permission of its own. It says so on the site instead of raising an alarm. */
  sight?: "skills" | "actions" | "guardrails" | "limits" | "usage";
}
/** What was stopped stays in the log for a while, also when many ordinary lines come after it. */
const KEEP_FLAGGED = 60;
/** How far the clocks of this machine and of Archestra may be apart. */
const SKEW_MS = 10_000;

const EMPTY: Memory = { rows: [], links: [], items: [], readAt: null, fails: 0, trouble: null, failingSince: null };
const LABEL: Record<TargetName, string> = { archestra: "Archestra", ninerouter: "9Router", coolify: "Coolify", trueforge: "TrueForge", notify: "Notify", proxmox: "Proxmox", board: "Борд" };
/** The names of the systems that come without a label, for the messages. */
const SYSTEM: Record<string, string> = {
  ...LABEL, brain: "Brain", register: "Register", corpus: "База DuckDB / Corpus", omnigraph: "OmniGraph", baalda: "Baalda",
  nod: "Nod", openmausbot: "OpenMausBot", vault: "Сейф",
};
const WHY: Record<Trouble, string> = {
  unreachable: "Не отговаря на събирача.",
  denied: "Отговаря, но отказва ключа на събирача. Системата може да работи, но не я виждаме.",
  unreadable: "Отговаря, но във вид, който събирачът не разбира. Системата може да работи, но не я виждаме.",
};

function sources(config: Config, show?: Show): Source[] {
  const { archestra, ninerouter: router, coolify: cool, trueforge: forge, notify: bell, proxmox: prox, board } = config.targets;
  const deploys = coolifyDeploys();
  const make = (name: string, target: TargetName, system: string, read: () => Promise<Reading>): Source => ({ name, target, system, label: LABEL[target], read });
  return [
    archestra && make("archestra-agents", "archestra", "archestra", () => archestraAgents(archestra)),
    archestra && make("archestra-mcp", "archestra", "archestra", () => archestraMcp(archestra)),
    ...(archestra ? ([
      ["skills", archestraSkills], ["actions", archestraActions], ["guardrails", archestraGuardrails], ["limits", archestraLimits], ["usage", archestraUsage],
    ] as const).map(([sight, read]) => ({ ...make(`archestra-${sight}`, "archestra", "archestra", () => read(archestra)), sight })) : []),
    router && make("ninerouter", "ninerouter", "ninerouter", () => ninerouter(router, config.probes)),
    cool && make("coolify", "coolify", "coolify", () => coolify(cool, deploys, config.volumeReader)),
    forge && make("trueforge", "trueforge", "trueforge", () => trueforge(forge)),
    bell && make("notify", "notify", "ops-scripts", () => notify(bell, config.notifyTools, config.notifyIgnore)),
    archestra && make("pillars", "archestra", "archestra", () => pillars(archestra, config.gatewaySlug)),
    prox && make("proxmox", "proxmox", "proxmox", () => proxmox(prox)),
    board ? make("board", "board", "ops-scripts", async () => ({ rows: [], work: await readBoard(board) }))
      : archestra && { ...make("board", "archestra", "ops-scripts", async () => ({ rows: [], work: await readBoardGateway(archestra, config.gatewaySlug) })), label: "Борд" },
    config.scripts && { name: "scripts", target: "local" as const, system: "ops-scripts", label: "скриптовете", read: timers(show) },
  ].filter((s) => s !== undefined && s !== false);
}

export class Collector {
  readonly sources: Source[];
  private readonly memory = new Map<string, Memory>();
  private readonly changes = new Changes();
  private readonly garage = new GarageRouting();
  private readonly codingGrants = new CodingGrants();
  private readonly history = new History();
  private readonly graphs = new OmniGraphMeter();
  private readonly answers = new AnswerChecks();
  private lastMade = 0;
  private readonly certificates: Certificates;
  private readonly machines: ReturnType<typeof machineBackups>;
  /** When this program itself called servers through Archestra. That use is measuring, not traffic. */
  private ownCalls: { from: number; to: number }[] = [];
  documents: { status: string; feed: string } | null = null;
  madeAt = 0;

  private readonly config: Config;
  private readonly log: (line: string) => void;

  constructor(config: Config, log: (line: string) => void = console.error, show?: Show) {
    this.config = config;
    this.log = log;
    this.sources = sources(config, show);
    this.certificates = new Certificates(config.certificateHosts);
    this.machines = machineBackups(config.targets.proxmox, config.guests);
    this.restore();
  }

  get problems() {
    return this.sources.filter((s) => !s.sight).flatMap((s) => {
      const m = this.of(s);
      return m.trouble ? [{ name: s.name, trouble: m.trouble }] : [];
    });
  }

  /** The parts that need a permission of their own, and how each of them is seen. */
  get sights() {
    return this.sources.flatMap((s) => {
      if (!s.sight) return [];
      const m = this.of(s);
      // A failed log read must not inherit the scope of a previous successful poll.
      const scope = !m.trouble && m.readAt && (s.sight === "actions" || s.sight === "guardrails") ? m.logScope ?? "unknown" : undefined;
      const state = m.trouble ?? (!m.readAt ? "pending" : scope === "own" ? "own" : "ok");
      return [{ id: s.sight, state, scope, readAt: m.readAt ?? undefined, facts: m.facts?.filter((f) => f.agent === undefined) }];
    });
  }

  /** The approval requests, with the time Notify was last read. Older than that they are never called current. */
  get approvals(): string | null {
    const bell = this.sources.find((s) => s.target === "notify");
    const m = bell && this.of(bell);
    return m?.readAt ? JSON.stringify({ version: 1, generatedAt: m.readAt, requests: m.requests ?? [] }) : null;
  }

  /** The numbers of each agent, only while they are fresh. An omitted agent has no verified numbers. */
  private withUsage(node: Seen): Seen {
    const source = this.sources.find((s) => s.sight === "usage");
    const memory = source && this.of(source);
    if (node.kind !== "agent") return node;
    if (node.factory) {
      const own = memory && !memory.trouble ? memory.days?.filter((r) => r.agent === node.key || r.agent === node.gatewayKey) : undefined;
      // No client-wide, type-wide or other user's totals. An ambiguous join is not a measurement.
      const access = this.codingGrants.forAgent(node.gatewayKey);
      const actions = this.memory.get("archestra-actions");
      const scope = actions?.logScope;
      const day = own?.length === 1 ? own[0]!.values : undefined;
      return { ...node, codingDay: day, codingAccess: access,
        toolsCount: node.toolsCount ?? access?.toolsCount,
        codingDayGap: day ? undefined : memory?.trouble ?? memory?.usageGap ??
          (node.gatewayAmbiguous || own?.length ? "ambiguous" : "unattributed"),
        codingLog: actions?.trouble || actions?.readAt !== node.observedAt ? undefined : node.codingLog,
        codingLogGap: actions?.trouble ?? (scope === "admin" ? undefined : scope ?? "unknown"),
      };
    }
    if (!node.key || !memory || memory.trouble) return node;
    const of = (agent: string) => (memory.facts ?? []).filter((f) => f.agent === agent).map(({ label, value }) => ({ label, value }));
    const [own, none] = [of(node.key), of("")];
    return none.length ? { ...node, stats: own.length ? own : none } : node;
  }

  private of = (s: Source): Memory => this.memory.get(s.name) ?? EMPTY;

  async cycle(now = Date.now()): Promise<void> {
    const startedAt = new Date(now).toISOString();
    // Inventories belong to this read only: not to state.json, history, feed, nodes or a future successful poll.
    const storage: StorageSnapshot = {};
    let guests: Guest[] | undefined;
    // A failed quality report cannot turn a healthy system red. No audit data in state.json.
    const reports = this.config.reports ? readReports(this.config.reports, now).catch(() => null) : undefined;
    const target = this.config.audit;
    const audit = target ? readAudit(target, target.view, target.datesView).catch(() => null) : undefined;
    const supplies = this.facts(now);
    const archestra = this.config.targets.archestra;
    // At most one permissions lookup per poll, and only after a log actually answered.
    let scopes: ReturnType<typeof archestraLogScopes> | undefined;
    await Promise.all(this.sources.map(async (source) => {
      const before = this.of(source);
      const measuring = source.name === "pillars" ? { from: Date.now(), to: Infinity } : null;
      if (measuring) this.ownCalls = [...this.ownCalls.slice(-9), measuring];
      try {
        const reading = await source.read();
        if (source.name === "proxmox") guests = reading.guests;
        for (const root of STORAGE_ROOTS) {
          const read = reading.storage?.[root];
          if (!read) continue;
          let left = 240;
          const groups = read.groups.slice(0, 32).map(group => {
            const items = group.items.slice(0, left);
            left -= items.length;
            return items.length === group.items.length ? group : { ...group, items, gap: "limited" as const };
          });
          storage[root] = { checkedAt: startedAt, groups, gap: groups.length < read.groups.length ? "limited" : read.gap };
        }
        if (measuring && archestra && storage.omnigraph) {
          const sample = storage.omnigraph;
          sample.graphStats = await this.graphs.read(archestra, this.config.gatewaySlug, sample, now).catch(() => null);
          sample.graphIssue = this.graphs.issue;
        }
        let logScope: LogScope | undefined;
        if (archestra && (source.sight === "actions" || source.sight === "guardrails")) {
          scopes ??= archestraLogScopes(archestra, this.config.collectorRole);
          logScope = (await scopes)[source.sight];
        }
        this.memory.set(source.name, { ...this.digest(before, reading, startedAt), logScope, readAt: startedAt, fails: 0, trouble: null, failingSince: null });
        if (before.trouble) this.log(`[collector] ${source.name}: works again`);
      } catch (error) {
        // Old rows stay with their old time, so the map shows their real age and nothing vanishes.
        const trouble = error instanceof ReadError ? error.trouble : "unreadable";
        for (const root of STORAGE_ROOTS) {
          if (source.name === (root === "coolify" || root === "proxmox" ? root : "pillars")) {
            storage[root] = { checkedAt: startedAt, groups: [], gap: trouble };
          }
        }
        this.memory.set(source.name, { ...before, fails: before.fails + 1, trouble, failingSince: before.failingSince ?? startedAt });
        if (before.trouble !== trouble) this.log(`[collector] ${source.name}: ${trouble}, ${error instanceof ReadError ? error.message : "unexpected answer"}`);
      } finally {
        if (measuring) measuring.to = Date.now();
      }
    }));
    const freshRows = (name: string) => {
      const m = this.memory.get(name);
      return m?.readAt === startedAt && !m.trouble ? m.rows : [];
    };
    const agents = freshRows("archestra-agents");
    const actions = this.memory.get("archestra-actions");
    if (actions?.readAt === startedAt && !actions.trouble) recordCalls(agents, actions.acts ?? [], now);
    if (archestra) await this.codingGrants.read(archestra, agents, freshRows("archestra-mcp"), now);
    if (this.config.probes) {
      const fresh = this.sources.flatMap((s) => {
        const m = this.of(s);
        return m.readAt === startedAt && !m.trouble ? m.rows : [];
      });
      // A read-only/--once collector can label selected rows as unproven but can never spend a slot.
      await this.answers.tick(this.config.probes, this.config.stateFile ? fresh : [], now, () => this.save());
    }
    this.publish(startedAt, target ? await audit : await this.gatewayAudit(), await supplies, await reports, storage, guests);
    this.save();
  }

  /** What runs out. A missing file is told as it is: it is not an empty list. */
  private async supplies(now: number) {
    const [{ state, rows }, certificates] = await Promise.all([readFacts(this.config.factsDir, "supplies"), this.certificates.read(now)]);
    return { file: state, rows: [...certificates, ...rows] };
  }

  /** Scores from the Register table through the gateway, when no audit endpoint is set. */
  private async gatewayAudit() {
    const archestra = this.config.targets.archestra;
    if (!archestra) return undefined;
    const alias: Record<string, string> = { ops: "ops watcher", blog: "blog agent", vault: "vault agent", audit: "audit agent", evaluation: "eval & book worker" };
    const bySection = new Map<string, string>();
    for (const row of this.memory.get("archestra-agents")?.rows ?? []) {
      if (row.kind !== "agent" || !row.label) continue;
      const slug = row.label.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
      bySection.set(slug, row.id);
      for (const [section, label] of Object.entries(alias)) if (row.label.toLowerCase() === label) bySection.set(section, row.id);
    }
    return readAuditGateway(archestra, this.config.gatewaySlug, bySection).catch(() => null);
  }

  private digest(before: Memory, reading: Reading, observedAt: string): Omit<Memory, "readAt" | "fails" | "trouble" | "failingSince"> {
    const usedBefore = new Map(before.rows.map((r) => [r.id, r.lastUsedAt]));
    const removed = new Set(reading.removed);
    // A gateway can acquire or lose a matching profile. Transfer the baseline, not a second map entry.
    const clients = new Map(before.rows.map((r) => [r.gatewayKey ?? r.key, r]));
    for (const row of reading.rows) {
      const caller = row.gatewayKey ?? row.key;
      const prior = row.factory && caller && clients.get(caller);
      if (prior && prior.machine === row.machine && prior.lastWorkAt && prior.lastWorkAt > (row.lastWorkAt ?? "")) row.lastWorkAt = prior.lastWorkAt;
      if (prior && prior.id !== row.id) {
        removed.add(prior.id);
        if (!usedBefore.has(row.id)) usedBefore.set(row.id, prior.lastUsedAt);
      }
    }
    const hasProblem = (r: Row) => r.state === "blocked" || (r.state === "ok" && (r.issues ?? 0) > 0);
    const problems = new Map(before.rows.filter(hasProblem).map((r) => [`${r.state}:${r.id}`, r.problemSince ?? r.observedAt]));
    const stopped = new Map(before.rows.filter((r) => r.state === "stopped").map((r) => [r.id, r.stoppedSince ?? r.observedAt]));
    const rows = reading.rows
      .filter((r) => !((r.state === "blocked" || r.state === "stopped") && !isCore(r.id) && this.config.quiet.has(r.id)))
      .map((r) => ({
        ...r, observedAt,
        problemSince: hasProblem(r) ? problems.get(`${r.state}:${r.id}`) ?? observedAt : undefined,
        stoppedSince: r.state === "stopped" ? stopped.get(r.id) ?? observedAt : undefined,
        // Real use since the last look. On the first look there is nothing to compare with.
        active: usedBefore.has(r.id) && r.lastUsedAt !== undefined && r.lastUsedAt > (usedBefore.get(r.id) ?? "") && !this.isOurs(r),
      }));
    const links = reading.links ?? [];
    const fresh = reading.acts ?? [];
    const listed = new Set(fresh.map((a) => a.id));
    const newest = (before.acts ?? []).map((a) => a.at).sort().at(-1);
    const news = before.readAt === null ? [] : fresh.filter((a) => a.server && (!newest || a.at > newest));
    const flagged = (before.acts ?? []).filter((a) => !listed.has(a.id) && (a.result === "blocked" || a.result === "suspicious")).slice(0, KEEP_FLAGGED);
    return { rows, removed: [...removed], links, items: reading.items ?? [], requests: reading.requests, work: reading.work, days: reading.days, usageGap: reading.usageGap, acts: [...fresh, ...flagged], facts: reading.facts, own: reading.own, news };
  }

  /** The gateway of this program is used by nobody else. A server it calls was used by us if the time fits. */
  private isOurs(row: Row): boolean {
    if (this.isOwnGateway(row)) return true;
    if (row.kind !== "mcp" || !calledByUs(row.label)) return false;
    const used = Date.parse(row.lastUsedAt ?? "");
    return this.ownCalls.some(({ from, to }) => used >= from - SKEW_MS && used <= to + SKEW_MS);
  }
  private isOwnGateway = (row: Row) => row.parentId === "archestra" && row.kind === "service" && row.label === this.config.gatewaySlug;

  /** Servers and clients that were used since the last look, by row id. true: a call ended in an error. */
  private traffic(rows: Seen[], now: string): Map<string, boolean> {
    const used = new Map(rows.filter((r) => r.active && r.observedAt === now).map((r) => [r.id, false]));
    const ownKey = rows.find(this.isOwnGateway)?.key;
    const servers = new Map(rows.filter((r) => r.kind === "mcp" && r.observedAt === now).map((r) => [r.label, r.id]));
    for (const m of this.memory.values()) {
      if (m.readAt !== now) continue; // an old answer that is shown again is no news
      for (const { server, agentKey, result } of m.news ?? []) {
        const id = servers.get(server);
        if (id && !(agentKey && agentKey === ownKey)) used.set(id, used.get(id) || result === "failed");
      }
    }
    return used;
  }

  /** The systems themselves. "Blocked" only when it is the system that is silent, not this machine's network. */
  private systems(now: string): Seen[] {
    const someoneAnswers = this.sources.some((s) => s.target !== "local" && this.of(s).fails === 0);
    const names = new Set(this.sources.filter((s) => s.target !== "notify" && s.target !== "board" && s.target !== "local").map((s) => s.system));
    const rows = [...names].flatMap((id): Seen[] => {
      const own = this.sources.filter((s) => s.system === id && s.target !== "notify" && s.target !== "board" && !s.sight).map((s) => this.of(s));
      if (own.some((m) => m.fails === 0)) return [{ id, state: "ok", observedAt: now, active: own.some((m) => m.rows.some((r) => r.active)) }];
      if (someoneAnswers && own.every((m) => m.trouble === "unreachable" && m.fails >= FAILS)) {
        const problemSince = own.flatMap((m) => m.failingSince ?? []).sort().at(-1) ?? now;
        return [{ id, state: "blocked", observedAt: now, problemSince, blockedReason: WHY.unreachable }];
      }
      const readAt = own.map((m) => m.readAt).filter((v) => v !== null).sort().at(-1);
      return readAt ? [{ id, state: "ok", observedAt: readAt }] : [];
    });
    // The collector runs on ops-scripts, so its own work is the check.
    rows.push(
      { id: "ops-scripts", state: "ok", observedAt: now },
      { id: "ops-scripts/script/live-os-collector", parentId: "ops-scripts", label: "Събирач за Live OS", kind: "script", state: "ok", observedAt: now, lastUsedAt: now, issues: this.problems.length, about: "Чете системите на всяка минута и дава данните на Live OS. Нищо не променя." },
    );
    return rows;
  }

  private links(used: Map<string, boolean>): Link[] {
    const ends = new Map<string, Link>();
    for (const s of this.sources) {
      for (const l of this.of(s).links) {
        // The other end of the real line: the tool server, or a client that has a place of its own.
        const end = l.from === "archestra" ? l.to : l.from;
        const before = ends.get(l.to);
        const failed = used.get(end) || before?.failed;
        ends.set(l.to, { from: "archestra", to: l.to, active: used.has(end) || (before?.active ?? false), ...(failed ? { failed } : {}) });
      }
    }
    return [...ends.values()];
  }

  /** Our own messages: what we cannot read. Without them a missing alarm would look like a quiet day. */
  private notices(now: string): Item[] {
    const items: Item[] = [];
    const add = (id: string, channel: Item["channel"], title: string, body: string, occurredAt: string, nodeId?: string) =>
      items.push({ id: `collector/${id}`, channel, level: "attention", title, body, source: "Събирач", occurredAt, nodeId });

    for (const s of this.sources) {
      const m = this.of(s);
      if (s.target === "notify" || s.sight || !m.trouble || m.fails < FAILS) continue;
      const what = { "archestra-agents": "Archestra: агенти", "archestra-mcp": "Archestra: MCP връзки" }[s.name] ?? s.label;
      add(`${s.name}/${Date.parse(m.failingSince!)}`, "alerts", `Няма данни от ${what}`, WHY[m.trouble], m.failingSince!, s.name === "board" ? undefined : s.system);
    }
    const bell = this.sources.find((s) => s.target === "notify");
    const m = bell && this.of(bell);
    if (!m || m.trouble) {
      const since = m?.failingSince ?? now;
      const body = m?.trouble ? `${WHY[m.trouble]} Може да има съобщения, които не се виждат тук.` : "Съобщенията от Notify още не идват тук.";
      for (const channel of ["alerts", "reports", "learning"] as const) {
        add(`notify-${channel}/${m ? Date.parse(since) : "off"}`, channel, m ? "Notify не се чете" : "Notify още не е свързан", body, since);
      }
    }
    return items;
  }

  /** Calls carry only the number of the agent. The name and the place on the map come from the list of agents. */
  private acts(nodes: Seen[]) {
    const byKey = new Map(nodes.flatMap((n) => [n.key, n.gatewayKey].flatMap((k) => k ? [[k, n] as const] : [])));
    const ownKey = nodes.find(this.isOwnGateway)?.key;
    // Our own reading, many times a minute, would bury what the others do.
    return this.sources.flatMap((s) => this.of(s).acts ?? []).filter((a) => !(a.agentKey && a.agentKey === ownKey)).map(({ agentKey, ...act }) => {
      const node = agentKey ? byKey.get(agentKey) : undefined;
      return { ...act, server: undefined, who: node?.label ?? act.who, nodeId: node?.id };
    }).sort((a, b) => b.at.localeCompare(a.at)).slice(0, 300);
  }

  private async facts(now: number) {
    const [supplies, backups, qmFile] = await Promise.all([this.supplies(now), this.backups(now), readFacts(this.config.factsDir, "qm")]);
    // One document from the QM machine's own collector; the site validates it.
    const qm = { file: qmFile.state, rows: qmFile.rows.slice(0, 1) };
    return { supplies, backups, qm };
  }

  private async backups(now: number) {
    const [file, machine] = await Promise.all([readFacts(this.config.factsDir, "backups"), this.machines(now)]);
    return { file: file.state, machine: machine.state, rows: [...machine.rows, ...file.rows], covered: [...new Set([...this.config.guests.values()].flat())] };
  }

  private publish(startedAt: string, audit: Awaited<ReturnType<typeof readAudit>> | null | undefined, { supplies, backups, qm }: { supplies: object; backups: object; qm: object },
    reports: Awaited<ReturnType<typeof readReports>> | null | undefined, storage: StorageSnapshot, guests?: Guest[]): void {
    this.madeAt = Math.max(Date.now(), this.lastMade + 1); // must grow, also if the clock steps back a little
    this.lastMade = this.madeAt;
    const envelope = { version: 1, generatedAt: new Date(this.madeAt).toISOString() };
    const rows = this.sources.flatMap((s) => this.of(s).rows);
    // A reader that reports its own system row (Coolify, the pillars, Proxmox)
    // wins over the generic system row: it carries the real state and numbers.
    const byId = new Map<string, Seen>();
    for (const r of [...this.systems(startedAt), ...rows]) {
      const before = byId.get(r.id);
      // The newer report wins; on a tie the reader's own row wins over the generic one.
      if (!before || r.observedAt >= before.observedAt) byId.set(r.id, r);
    }
    const inventory = this.sources.filter((s) => s.name === "archestra-agents" || s.name === "archestra-mcp").map(this.of);
    const connections = inventory.flatMap((m) => m.links);
    const freshLinks = new Set(inventory.filter((m) => m.readAt === startedAt && !m.trouble)
      .flatMap((m) => [...m.links.map((l) => l.to), ...m.rows.filter((n) => n.kind === "mcp").map((n) => n.id)]));
    this.garage.project(byId, connections, guests, this.config.guests, startedAt, freshLinks);
    const nodes = [...byId.values()].slice(0, 3000).map((n) => this.withUsage(this.answers.project(n, Date.parse(startedAt))));
    const removed = this.sources.flatMap((s) => this.of(s).readAt === startedAt ? this.of(s).removed ?? [] : [])
      .filter((id) => !byId.has(id)).slice(0, 3000);
    this.history.note(nodes.filter((n) => n.observedAt === startedAt), startedAt);
    const used = this.traffic(nodes, startedAt);
    const shown = nodes.map((n) => ({
      ...n, unproven: undefined, key: undefined, gatewayKey: undefined, marks: undefined, ...(used.has(n.id) && !n.garageId && n.state !== "stopped" ? { active: true, ...(used.get(n.id) ? { failed: true } : {}) } : {}),
    }));
    // The rest is what we last knew, kept for the map to age. It is no news.
    this.changes.note(nodes.filter((n) => n.observedAt === startedAt), (id) => SYSTEM[id] ?? id);
    // One happening, one message: the same change is not shown in both Скриптове and Диагностика.
    const seenChange = new Set<string>();
    const changes = this.changes.items.filter((i) => {
      const key = `${i.nodeId}|${i.title}|${i.occurredAt}`;
      if (seenChange.has(key)) return false;
      seenChange.add(key);
      return true;
    });
    const notices = this.notices(startedAt).filter((item) => !item.nodeId || !byId.get(item.nodeId)?.garageId);
    const own: (Item | Change)[] = [...this.garage.alerts, ...notices, ...changes];
    // Absence/failure is not an empty task list. Prefer the board; the Notify fallback is explicitly partial.
    const available = (name: string) => {
      const source = this.sources.find((s) => s.name === name);
      const memory = source && this.of(source);
      return memory && !memory.trouble ? memory.work : undefined;
    };
    const work = available("board") ?? available("notify");
    const status = { ...envelope, audit, supplies, backups, qm, weekly: reports === null ? null : reports?.weekly, removed: removed.length ? removed : undefined,
      nodes: shown, history: this.history.document, links: this.links(used), sights: this.sights, events: this.acts(nodes) };
    const detailed = JSON.stringify({ ...status, storage });
    this.documents = {
      // Do not lose the map if inventory names would exceed the site's snapshot limit.
      status: Buffer.byteLength(detailed) <= 4 * 1024 * 1024 ? detailed : JSON.stringify(status),
      feed: JSON.stringify({ ...envelope, work, items: [...own, ...this.sources.flatMap((s) => this.of(s).items)]
        // Smart alarms: an alarm naming a board task leaves the active list
        // as soon as that task is done; 12 hours only for unresolved ones.
        .map((item) => {
          if (item.channel !== "alerts" || !work) return item;
          const ref = item.title.match(/#(\d+)/)?.[1];
          const done = ref && work.tasks.some((t) => t.id.replace(/^#/, "") === ref && t.status === "done");
          return done ? { ...item, transition: "recovered" as const } : item;
        }).slice(0, 1000) }),
    };
  }

  /** Kept over a restart, so a system that is down at that moment does not vanish from the map. */
  private save(): boolean {
    if (!this.config.stateFile) return false;
    try {
      const next = `${this.config.stateFile}.new`;
      writeFileSync(next, JSON.stringify({ lastMade: this.lastMade, memory: [...this.memory], changes: this.changes.memory, garage: this.garage.saved, graphs: this.graphs.saved, history: this.history.saved, ownCalls: this.ownCalls.filter((c) => Number.isFinite(c.to)), answers: this.answers.memory }), { mode: 0o600 });
      renameSync(next, this.config.stateFile);
      return true;
    } catch {
      this.log("[collector] cannot save its state");
      return false;
    }
  }

  private restore(): void {
    if (!this.config.stateFile) return;
    try {
      const saved = JSON.parse(readFileSync(this.config.stateFile, "utf8")) as { lastMade: number; memory: [string, Memory][]; changes?: ChangesMemory; garage?: GarageMemory; graphs?: GraphMemory; history?: HistoryMemory; ownCalls?: { from: number; to: number }[]; answers?: AnswerMemory };
      for (const [name, memory] of saved.memory) {
        // Drop old profile lists before the first poll, including when the upstream stays offline.
        for (const row of memory.rows) if ("toolNames" in row) delete row.toolNames;
        this.memory.set(name, { ...EMPTY, ...memory });
      }
      this.garage.restore(saved.garage);
      this.graphs.restore(saved.graphs);
      this.changes.restore(saved.changes);
      this.history.restore(saved.history);
      this.ownCalls = saved.ownCalls ?? [];
      if (Array.isArray(saved.answers?.results)) this.answers.memory = saved.answers;
      // A clock that was far ahead must not push our times into the future for good.
      if (saved.lastMade < Date.now() + 60_000) this.lastMade = saved.lastMade;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") this.log("[collector] saved state is unreadable, starting empty");
    }
  }
}
