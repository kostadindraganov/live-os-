import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { ReadError } from "./http.mts";
import type { Reading, Row } from "./readers.mts";

/**
 * The scripts of this machine: its own systemd timers and how each last run ended.
 * Only `systemctl show` is ever called, and only the properties named below are asked for.
 * Command lines, environments and logs may hold secrets, so they are never read.
 */
const TIMER = ["Id", "Unit", "ActiveState", "UnitFileState", "FragmentPath", "NextElapseUSecRealtime"];
const SERVICE = ["Id", "Description", "ActiveState", "Result", "ExecMainStatus", "ExecMainStartTimestamp"];

export type Show = (args: string[]) => Promise<string>;
export type ScriptRow = Row & { exitCode?: number; nextRunAt?: string };

const systemctl: Show = (args) => new Promise((resolve, reject) => {
  // Plain UTC times, the same on every systemd version.
  const env: Record<string, string> = { PATH: "/usr/bin:/bin", LC_ALL: "C", TZ: "UTC" };
  execFile("systemctl", args, { env: env as NodeJS.ProcessEnv, timeout: 10_000, maxBuffer: 4 * 1024 * 1024 }, (error, stdout) =>
    error ? reject(new ReadError("unreachable", "systemd did not answer")) : resolve(stdout));
});

const show = async (run: Show, properties: string[], units: string[]): Promise<Record<string, string>[]> => {
  const answer = await run(["show", "--no-pager", `--property=${properties.join(",")}`, "--", ...units]);
  return answer.split(/\n\s*\n/).map((block) => Object.fromEntries(
    block.split("\n").filter((line) => line.includes("=")).map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1).trim()]),
  )).filter((unit) => unit.Id);
};

const time = (value = "") => {
  const [, day, clock] = /(\d{4}-\d\d-\d\d) (\d\d:\d\d:\d\d)(?:\.\d+)? UTC$/.exec(value) ?? [];
  return day ? new Date(`${day}T${clock}Z`).toISOString() : undefined;
};

const ENDED: Record<string, string> = {
  timeout: "Не свърши навреме и беше прекъснат.",
  "oom-kill": "Прекъснат е, защото паметта не стигна.",
  signal: "Прекъснат е от системата.",
  "core-dump": "Срина се.",
  watchdog: "Спря да отговаря и беше прекъснат.",
};

/** A plain name stays as it is. One that must be changed gets a mark made from the whole name, so no two timers share an id. */
function idOf(name: string): string {
  const plain = name.replace(/[^a-z0-9._:-]/gi, "_");
  if (plain === name && name.length <= 80) return name;
  return `${plain.slice(0, 67)}-${createHash("sha256").update(name).digest("hex").slice(0, 12)}`;
}

/** The exit codes of the factory: 0 all is well, 10 found a problem, 1 could not see. Anything else is a crash. */
function verdict(result: string, code: number): Pick<ScriptRow, "state" | "issues" | "blockedReason" | "about"> {
  if (Object.hasOwn(ENDED, result)) return { state: "blocked", blockedReason: ENDED[result] };
  // The script did its job. What it found is an alarm of its own, not a broken script.
  if (code === 10) return { state: "ok", issues: 1, about: "Последната проверка откри проблем (код 10)." };
  const reason = code === 1 ? "Последното пускане не успя да провери (код 1). Не знаем дали е наред това, което пази."
    : code !== 0 ? `Последното пускане спря с грешка, код ${code}.`
    : result !== "success" && result !== "exec-condition" ? "Последното пускане не започна както трябва."
    : undefined;
  return reason ? { state: "blocked", blockedReason: reason } : { state: "ok" };
}

/** Keeps how the last finished run ended, so a failure does not look healed while the next run is still going. */
export function timers(run: Show = systemctl): () => Promise<Reading> {
  const finished = new Map<string, Partial<ScriptRow>>();
  return async () => {
    const all = await show(run, TIMER, ["*.timer"]);
    if (all.length === 0) throw new ReadError("unreadable", "systemd named no timers"); // every machine has some
    // What the owner of the machine put there. Timers of the Linux packages live elsewhere.
    const own = all.filter((t) => t.FragmentPath?.startsWith("/etc/systemd/system/") && t.Unit);
    const services = own.length ? await show(run, SERVICE, [...new Set(own.map((t) => t.Unit!))]) : [];
    const byId = new Map(services.map((s) => [s.Id, s]));

    const rows = own.flatMap((timer): ScriptRow[] => {
      const service = byId.get(timer.Unit!);
      if (!service) throw new ReadError("unreadable", "systemd left out a service");
      const waiting = timer.ActiveState === "active";
      // Switched off on purpose: nothing is meant to run, so there is nothing to report.
      if (!waiting && timer.ActiveState !== "failed" && timer.UnitFileState !== "enabled") return [];

      const name = timer.Id!.replace(/\.timer$/, "");
      const startedAt = time(service.ExecMainStartTimestamp);
      const running = service.ActiveState === "activating" || service.ActiveState === "active";
      const code = Number(service.ExecMainStatus);
      if (!Number.isInteger(code)) throw new ReadError("unreadable", "systemd gave no exit code");
      if (!running) {
        const never = !startedAt && service.Result === "success";
        if (!never) finished.set(name, {
          ...verdict(service.Result ?? "", code),
          exitCode: Object.hasOwn(ENDED, service.Result ?? "") ? undefined : code, // then it is a signal number
        });
      }
      const last = waiting ? finished.get(name) : { state: "blocked" as const, blockedReason: "Таймерът му е спрян. Скриптът не се пуска сам." };
      const known = finished.has(name);
      const what = service.Description && service.Description !== service.Id ? service.Description : undefined;
      const about = [last?.about, what, known ? undefined
        : startedAt ? "Първото му пускане още не е свършило." : "Още не е пускан след последния рестарт на машината."]
        .filter((part) => part !== undefined).map((part) => part.replace(/(?<![.!?…])$/, ".")).join(" ");
      return [{
        id: `ops-scripts/script/${idOf(name)}`,
        parentId: "ops-scripts", kind: "script",
        // Words, not a file name: "archestra-…" would look like a key and be hidden.
        label: name.replace(/[-_]+/g, " ").trim().slice(0, 60),
        state: "ok", ...last,
        about: about.slice(0, 400) || undefined,
        // Without a finished run there is no result, and Live OS shows it as unknown, not as fine.
        lastUsedAt: known ? startedAt : undefined,
        nextRunAt: time(timer.NextElapseUSecRealtime),
      }];
    });
    return { rows };
  };
}
