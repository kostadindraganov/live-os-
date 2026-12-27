import { readFileSync } from "node:fs";
import { isIP } from "node:net";
import { isNocodb, reportFields, type ReportsTarget } from "./reports.mts";
import { aliases, type Plan } from "./answers.mts";
import type { RoleClaim } from "./readers.mts";

/** Where one system is read from. No url: it is not read, and stays "Не е свързано" on the map. */
export interface Target { url: string; key: string }
export type TargetName = "archestra" | "ninerouter" | "coolify" | "trueforge" | "notify" | "proxmox" | "board";

export interface Config {
  host: string;
  port: number;
  readKey: string;
  stateFile: string | null;
  /** Ids stopped on purpose. While stopped they are left out, so a planned stop is not an alarm. */
  quiet: Set<string>;
  notifyTools: { status: string; events: string };
  /** Events of Notify that are not messages for him, by id. */
  notifyIgnore: Set<string>;
  /** Read the systemd timers of this machine. */
  scripts: boolean;
  /** The read-only Archestra gateway the pillar counts are read through. */
  gatewaySlug: string;
  /** The Archestra role behind our key. Read only when Archestra cannot tell our permissions itself. */
  collectorRole?: RoleClaim;
  targets: Partial<Record<TargetName, Target>>;
  /** Optional, separate Coolify token with read only, never read:sensitive. */
  volumeReader?: Target;
  /** Where the checks of this machine leave their facts. null: nowhere yet. */
  factsDir: string | null;
  certificateHosts: string[];
  /** The number of a guest in Proxmox and the systems that live in it. */
  guests: Map<number, string[]>;
  probes?: Plan;
  reports?: ReportsTarget;
  audit?: Target & { view?: string; datesView?: string };
}

/** Keys travel in a header, so plain http is only for this machine, the home network and Tailscale. */
export function isPrivateHost(host: string): boolean {
  if (host === "localhost" || host === "[::1]" || host === "::1") return true;
  if (isIP(host) !== 4) return false;
  const [a = 0, b = 0] = host.split(".").map(Number);
  return a === 127 || a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127);
}

const NAMES: [TargetName, prefix: string, keyNeeded: boolean][] = [
  ["archestra", "ARCHESTRA", true],
  ["ninerouter", "NINEROUTER", true],
  ["coolify", "COOLIFY", true],
  ["trueforge", "TRUEFORGE", false],
  ["notify", "NOTIFY", false],
  ["proxmox", "PROXMOX", true],
  ["board", "BOARD_TASKS", true],
];

type Env = Record<string, string | undefined>;

/** A key comes from a file (systemd credentials), or from the environment for a quick try by hand. */
function readKeyFrom(env: Env, name: string): string {
  const file = env[`${name}_FILE`];
  const value = (file ? readFileSync(file, "utf8") : env[name] ?? "").trim();
  if (/\s/.test(value)) throw new Error(`${name} must be one line without spaces`);
  return value;
}

export function readConfig(env: Env): Config {
  const host = env.COLLECTOR_HOST ?? "127.0.0.1";
  if (!isPrivateHost(host)) throw new Error("COLLECTOR_HOST must be one private or Tailscale address of this machine");
  const port = Number(env.COLLECTOR_PORT ?? 8787);
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error("COLLECTOR_PORT is not a port");
  const readKey = readKeyFrom(env, "COLLECTOR_READ_KEY");
  if (readKey.length < 32) throw new Error("COLLECTOR_READ_KEY needs at least 32 characters");

  const scripts = env.COLLECTOR_SCRIPTS?.trim() || "off";
  if (scripts !== "off" && scripts !== "systemd") throw new Error("COLLECTOR_SCRIPTS must be systemd or off");

  const targets: Config["targets"] = {};
  for (const [name, prefix, keyNeeded] of NAMES) {
    const raw = env[`${prefix}_URL`]?.trim();
    if (!raw) continue;
    if (!URL.canParse(raw)) throw new Error(`${prefix}_URL is not an address`);
    const url = new URL(raw);
    if (url.username || url.password || url.search) throw new Error(`${prefix}_URL must not carry a key`);
    if (url.protocol !== "https:" && !(url.protocol === "http:" && isPrivateHost(url.hostname))) {
      throw new Error(`${prefix}_URL must be https, or http on a private or Tailscale address`);
    }
    const key = readKeyFrom(env, `${prefix}_KEY`);
    if (keyNeeded && !key) throw new Error(`${prefix}_KEY is missing`);
    if (key && key === readKey) throw new Error(`${prefix}_KEY must differ from COLLECTOR_READ_KEY`);
    targets[name] = { url: url.href.replace(/\/$/, ""), key };
  }
  let audit: Config["audit"];
  const raw = env.AUDIT_SCORES_URL?.trim();
  if (raw) {
    const url = new URL(raw);
    const view = env.AUDIT_SCORES_VIEW?.trim() || undefined;
    const key = readKeyFrom(env, "AUDIT_SCORES_KEY");
    if (url.username || url.password || url.search || url.hash || (url.protocol !== "https:" && !(url.protocol === "http:" && isPrivateHost(url.hostname)))) {
      throw new Error("AUDIT_SCORES_URL must be a private or HTTPS endpoint without credentials or query");
    }
    if (!key || key === readKey || Object.values(targets).some((t) => t.key === key)) throw new Error("Audit needs a separate read-only credential");
    if (view && !/^[a-z0-9_-]{1,80}$/i.test(view)) throw new Error("Invalid audit view");
    const datesView = env.AUDIT_SCORES_DATES_VIEW?.trim() || undefined;
    if (datesView && (!view || !/^[a-z0-9_-]{1,80}$/i.test(datesView))) throw new Error("Invalid audit dates view");
    audit = { url: url.href, key, view, datesView };
  }
  let probes: Plan | undefined;
  if (env.ANSWER_PROBES_FILE) {
    const url = new URL(env.ANSWER_PROBE_URL ?? "");
    const key = readKeyFrom(env, "ANSWER_PROBE_KEY");
    if (url.search || url.username || url.password || url.hash ||
        !(url.protocol === "https:" || (url.protocol === "http:" && isPrivateHost(url.hostname)))) throw Error("Invalid answer endpoint");
    if (!key || key === readKey || key === audit?.key || Object.values(targets).some((t) => key === t.key)) throw Error("A dedicated probe credential is required");
    let rows: unknown;
    try { rows = JSON.parse(readFileSync(env.ANSWER_PROBES_FILE, "utf8")); } catch { throw Error("Unreadable probe allowlist"); }
    probes = { url: url.href, key, aliases: aliases(rows), paid: env.ANSWER_ALLOW_METERED === "yes" };
  }
  let reports: ReportsTarget | undefined;
  if (env.AGENT_REPORTS_URL) {
    const url = new URL(env.AGENT_REPORTS_URL);
    const view = env.AGENT_REPORTS_VIEW?.trim() || undefined;
    if (url.username || url.password || url.search || url.hash || (view && !/^[a-z0-9_-]{1,80}$/i.test(view)) ||
      !(url.protocol === "https:" || (url.protocol === "http:" && isPrivateHost(url.hostname)))) throw Error("Invalid agent reports source");
    if ((view || env.AGENT_REPORTS_COLUMNS_FILE) && !isNocodb(url.href)) throw Error("AGENT_REPORTS_VIEW and AGENT_REPORTS_COLUMNS_FILE need the NocoDB v3 records address");
    const key = readKeyFrom(env, "AGENT_REPORTS_KEY");
    if (!key || key===readKey || key===probes?.key || key===audit?.key || Object.values(targets).some(t=>t.key===key)) throw Error("Dedicated report reader required");
    let fields: ReportsTarget["fields"];
    if (env.AGENT_REPORTS_COLUMNS_FILE) {
      try { fields = reportFields(JSON.parse(readFileSync(env.AGENT_REPORTS_COLUMNS_FILE,"utf8"))); }
      catch { throw Error("Invalid reports column mapping"); }
    }
    reports={url:url.href,key,view,fields};
  }
  let collectorRole: RoleClaim | undefined;
  const roleId = env.ARCHESTRA_COLLECTOR_ROLE?.trim();
  if (roleId) {
    const name = env.ARCHESTRA_COLLECTOR_ROLE_NAME?.trim() || "live-os-collector";
    const account = env.ARCHESTRA_COLLECTOR_ACCOUNT?.trim() || undefined;
    if (!/^[a-z0-9][a-z0-9_:-]{0,79}$/i.test(roleId)) throw new Error("ARCHESTRA_COLLECTOR_ROLE must be the id of one role");
    if (!/^[a-z0-9][a-z0-9_: -]{0,79}$/i.test(name)) throw new Error("ARCHESTRA_COLLECTOR_ROLE_NAME must be the name of one role");
    if (account && !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(account)) throw new Error("ARCHESTRA_COLLECTOR_ACCOUNT must be the id of one service account");
    collectorRole = { id: roleId, name, account };
  }
  const factsDir = env.COLLECTOR_FACTS_DIR?.trim() || null;
  if (factsDir && !factsDir.startsWith("/")) throw new Error("COLLECTOR_FACTS_DIR must be a full path");
  const certificateHosts = [...new Set((env.COLLECTOR_CERT_HOSTS ?? "").split(",").map((h) => h.trim().toLowerCase()).filter(Boolean))];
  if (certificateHosts.length > 60 || certificateHosts.some((h) => !/^[a-z0-9](?:[a-z0-9.-]{0,98}[a-z0-9])?$/.test(h))) throw new Error("COLLECTOR_CERT_HOSTS must be a list of host names");
  const guests = new Map<number, string[]>();
  for (const pair of (env.COLLECTOR_GUESTS ?? "").split(",").map((p) => p.trim()).filter(Boolean)) {
    const [, id, system] = /^(\d{2,9})=([a-z0-9][a-z0-9._:\/-]{0,119})$/i.exec(pair) ?? [];
    if (!id || !system) throw new Error("COLLECTOR_GUESTS must be a list like 102=coolify,143=brain");
    guests.set(Number(id), [...(guests.get(Number(id)) ?? []), system]);
  }
  const volumeKey = readKeyFrom(env, "COOLIFY_STORAGE_KEY");
  if (volumeKey && (!targets.coolify || volumeKey === readKey || Object.values(targets).some(t => t.key === volumeKey) ||
    [audit?.key, probes?.key, reports?.key].includes(volumeKey))) throw Error("Coolify storage requires its own metadata-only key");
  return {
    volumeReader: volumeKey && targets.coolify ? { url: targets.coolify.url, key: volumeKey } : undefined,
    factsDir, certificateHosts, guests, collectorRole,
    host, port, readKey, targets, audit, probes, reports, scripts: scripts === "systemd",
    stateFile: env.STATE_DIRECTORY ? `${env.STATE_DIRECTORY}/state.json` : null,
    quiet: new Set((env.COLLECTOR_QUIET ?? "").split(",").map((id) => id.trim()).filter(Boolean)),
    notifyIgnore: new Set((env.NOTIFY_IGNORE_EVENTS ?? "").split(",").map((id) => id.trim()).filter(Boolean)),
    notifyTools: { status: env.NOTIFY_STATUS_TOOL ?? "get_status", events: env.NOTIFY_EVENTS_TOOL ?? "events" },
    gatewaySlug: /^[a-z0-9][a-z0-9-]{0,79}$/.test(env.ARCHESTRA_GATEWAY_SLUG ?? "") ? env.ARCHESTRA_GATEWAY_SLUG! : "live-os-collector-2",
  };
}
