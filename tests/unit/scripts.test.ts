import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Changes } from "../../collector/changes.mts";
import { Collector, FAILS } from "../../collector/collector.mts";
import { readConfig } from "../../collector/config.mts";
import type { ScriptRow, Show } from "../../collector/timers.mts";
import { timers } from "../../collector/timers.mts";
import type { NodeView } from "@/lib/contract";
import { dedupe } from "@/lib/dedupe";
import { runText, scriptsOf, untilText } from "@/lib/scripts";
import { stateOf } from "@/lib/state";
import { FeedKeeper, SnapshotKeeper } from "@/server/keepers";

const T0 = Date.parse("2026-12-25T10:00:00Z");
const at = (minutes: number) => new Date(T0 + minutes * 60_000).toISOString();
/** As systemd 252 prints it with TZ=UTC, taken from a real run. */
const stamp = (minutes: number) => `Fri ${at(minutes).slice(0, 10)} ${at(minutes).slice(11, 19)} UTC`;

type Unit = Record<string, string>;
let machine: { timer: Unit; service: Unit }[];
let calls: string[][];
const script = (name: string, service: Unit = {}, timer: Unit = {}) => ({
  timer: { Id: `${name}.timer`, Unit: `${name}.service`, ActiveState: "active", UnitFileState: "enabled", FragmentPath: `/etc/systemd/system/${name}.timer`, NextElapseUSecRealtime: stamp(30), ...timer },
  service: { Id: `${name}.service`, Description: `${name}.service`, ActiveState: "inactive", Result: "success", ExecMainStatus: "0", ExecMainStartTimestamp: stamp(-5), ...service },
});
const failed = (code: number) => ({ ActiveState: "failed", Result: "exit-code", ExecMainStatus: String(code) });
const show: Show = async (args) => {
  calls.push(args);
  const names = args.slice(args.indexOf("--") + 1);
  const units = names[0] === "*.timer" ? machine.map((m) => m.timer) : machine.map((m) => m.service).filter((s) => names.includes(s.Id!));
  return units.map((u) => Object.entries(u).map(([k, v]) => `${k}=${v}`).join("\n")).join("\n\n");
};
const read = async () => Object.fromEntries((await timers(show)()).rows.map((r) => [r.id.split("/").at(-1)!, r as ScriptRow]));

beforeEach(() => {
  vi.useFakeTimers({ now: T0, toFake: ["Date"] });
  machine = [script("backup-check")];
  calls = [];
});
afterEach(() => { vi.useRealTimers(); });

describe("scripts: reading systemd", () => {
  it("tells apart success, a found problem, a blind check, a crash and an interrupted run", async () => {
    machine = [
      script("fine", { Description: "Проверява копията" }), script("found", failed(10)), script("found-allowed", { ExecMainStatus: "10" }),
      script("blind", failed(1)), script("crash", failed(21)), script("slow", { ActiveState: "failed", Result: "timeout", ExecMainStatus: "15" }),
      script("sigusr", { ActiveState: "failed", Result: "signal", ExecMainStatus: "10" }),
      script("never", { ExecMainStartTimestamp: "" }), script("no-start", { ActiveState: "failed", Result: "resources" }),
    ];
    const rows = await read();
    expect(rows.fine).toEqual({ id: "ops-scripts/script/fine", parentId: "ops-scripts", kind: "script", label: "fine", state: "ok", exitCode: 0, about: "Проверява копията.", lastUsedAt: at(-5), nextRunAt: at(30) });
    expect(rows.found).toMatchObject({ state: "ok", issues: 1, exitCode: 10 });
    expect(rows["found-allowed"]).toMatchObject({ state: "ok", issues: 1, exitCode: 10 });
    expect(rows.blind).toMatchObject({ state: "blocked", exitCode: 1, blockedReason: expect.stringContaining("не успя да провери") });
    expect(rows.crash).toMatchObject({ state: "blocked", exitCode: 21, blockedReason: expect.stringContaining("код 21") });
    expect(rows.slow).toMatchObject({ state: "blocked", exitCode: undefined, blockedReason: expect.stringContaining("навреме") });
    expect(rows.sigusr).toMatchObject({ state: "blocked", exitCode: undefined });
    expect(rows.never).toMatchObject({ state: "ok", about: expect.stringContaining("Още не е пускан") });
    expect(rows.never!.lastUsedAt).toBeUndefined();
    expect(rows.never).not.toHaveProperty("exitCode");
    expect(rows["no-start"]).toMatchObject({ state: "blocked" });
  });

  it("shows only the owner's timers, and a stopped timer is not a quiet one", async () => {
    machine = [
      script("mine"), script("logrotate", failed(1), { FragmentPath: "/usr/lib/systemd/system/logrotate.timer" }),
      script("broken-timer", {}, { ActiveState: "failed" }), script("stopped", {}, { ActiveState: "inactive" }),
      script("switched-off", {}, { ActiveState: "inactive", UnitFileState: "disabled" }),
    ];
    const rows = await read();
    expect(Object.keys(rows)).toEqual(["mine", "broken-timer", "stopped"]);
    expect(rows["broken-timer"]).toMatchObject({ state: "blocked", blockedReason: expect.stringContaining("Таймерът му е спрян") });
    expect(rows.stopped).toMatchObject({ state: "blocked" });
  });

  it("a failure does not look healed while the next run is still going", async () => {
    const reader = timers(show);
    machine = [script("a", failed(3))];
    await reader();
    machine = [script("a", { ActiveState: "activating", ExecMainStartTimestamp: stamp(1) })];
    expect((await reader()).rows[0]).toMatchObject({ state: "blocked", exitCode: 3, lastUsedAt: at(1) });
    machine = [script("a", { ExecMainStartTimestamp: stamp(1) })];
    expect((await reader()).rows[0]).toMatchObject({ state: "ok", exitCode: 0 });
  });

  it("a first run that is still going is not a success", async () => {
    machine = [script("a", { ActiveState: "activating" })];
    expect((await read()).a).toMatchObject({ lastUsedAt: undefined, about: expect.stringContaining("още не е свършило") });
  });

  it("only asks, and only for the named properties", async () => {
    await read();
    expect(new Set(calls.map((c) => c[0]))).toEqual(new Set(["show"]));
    expect(calls.map((c) => c.find((a) => a.startsWith("--property="))).join()).not.toMatch(/Environment|ExecStart(?!Timestamp)|=.*StatusText|Credential/);
  });

  it("the service has a fixed user: with DynamicUser systemctl does not answer in a container", () => {
    const [unit, users] = ["service", "sysusers.conf"].map((end) => readFileSync(`collector/live-os-collector.${end}`, "utf8"));
    expect(unit).not.toMatch(/^DynamicUser=/m);
    const name = /^User=(.+)$/m.exec(unit!)![1];
    expect(users).toMatch(new RegExp(`^u ${name} 63192 `, "m"));
    // What DynamicUser switched on by itself must be written out.
    for (const line of ["ProtectSystem=strict", "PrivateTmp=yes", "NoNewPrivileges=yes", "RemoveIPC=yes", "RestrictSUIDSGID=yes"]) expect(unit).toContain(`\n${line}\n`);
  });

  it("another shape is an error, not an empty list", async () => {
    await expect(timers(async () => "")()).rejects.toThrow("no timers");
    machine = [script("a", { ExecMainStatus: "?" })];
    await expect(read()).rejects.toThrow("no exit code");
    machine = [script("a", { Id: "other.service" })];
    await expect(read()).rejects.toThrow("left out a service");
  });
});

const collector = (extra: Record<string, string> = {}, run = show) =>
  new Collector(readConfig({ COLLECTOR_READ_KEY: "r".repeat(40), COLLECTOR_SCRIPTS: "systemd", ...extra }), () => {}, run);
interface Doc { nodes: Record<string, unknown>[]; items: Record<string, unknown>[] }
const status = (c: Collector) => JSON.parse(c.documents!.status) as Doc;
const feed = (c: Collector) => JSON.parse(c.documents!.feed) as Doc;
const changes = (c: Collector) => feed(c).items.filter((i) => String(i.id).startsWith("change/"));
const cycle = async (c: Collector, minute: number) => { vi.setSystemTime(T0 + minute * 60_000); await c.cycle(); };

describe("scripts: in the collector", () => {
  it("is off until asked for, and refuses a strange setting", async () => {
    const off = collector({ COLLECTOR_SCRIPTS: "" });
    await cycle(off, 0);
    expect(calls).toEqual([]);
    expect(() => collector({ COLLECTOR_SCRIPTS: "yes" })).toThrow("COLLECTOR_SCRIPTS");
  });

  it("is accepted by Live OS without a refused row, also with a name that looks like a key", async () => {
    machine = [script("archestra-config-backup-daily", failed(2)), script("quota-check")];
    const c = collector();
    await cycle(c, 0);
    machine[0] = script("archestra-config-backup-daily");
    await cycle(c, 1);
    const [snapshot, messages] = [new SnapshotKeeper(), new FeedKeeper()];
    snapshot.ingest(status(c), Date.now());
    messages.ingest(feed(c), Date.now());
    expect([snapshot.rejected, messages.rejected]).toEqual([0, 0]);
    const row = snapshot.view().nodes.find((n) => n.label === "archestra config backup daily")!;
    expect(row).toMatchObject({ exitCode: 0, nextRunAt: at(30), parentId: "ops-scripts" });
    // The message leads to the same row, even though the id itself is hidden.
    expect(messages.items.find((i) => i.channel === "scripts")).toMatchObject({ nodeId: row.id, title: "archestra config backup daily: отново е наред" });
  });

  it("says what changed, once, and history is not red", async () => {
    const c = collector();
    await cycle(c, 0);
    expect(changes(c)).toEqual([]); // the first look compares with nothing
    machine = [script("backup-check", failed(21))];
    await cycle(c, 1);
    await cycle(c, 2);
    expect(changes(c)).toMatchObject([{ channel: "scripts", level: "blocked", title: "backup check: има проблем", nodeId: "ops-scripts/script/backup-check", occurredAt: at(1) }]);
    machine = [script("backup-check")];
    await cycle(c, 3);
    expect(changes(c).map((i) => i.level)).toEqual(["info", "attention"]);
  });

  it("keeps the history over a restart", async () => {
    const STATE_DIRECTORY = mkdtempSync(join(tmpdir(), "collector-"));
    const first = collector({ STATE_DIRECTORY });
    await cycle(first, 0);
    machine = [script("backup-check", failed(1))];
    const second = collector({ STATE_DIRECTORY });
    await cycle(second, 1);
    const third = collector({ STATE_DIRECTORY });
    await cycle(third, 2);
    expect(changes(third)).toMatchObject([{ occurredAt: at(1) }]);
  });

  it.each([[0, "отново е наред", "info"], [21, "има проблем", "blocked"]] as const)(
    "a restart during the next run is no recovery; only the finished run is, with code %i", async (code, title, level) => {
      const STATE_DIRECTORY = mkdtempSync(join(tmpdir(), "collector-"));
      const first = collector({ STATE_DIRECTORY });
      await cycle(first, 0);
      machine = [script("backup-check", failed(21))];
      await cycle(first, 1);
      const incident = { title: "backup check: има проблем", level: "blocked", occurredAt: at(1) };
      machine = [script("backup-check", { ActiveState: "activating", ExecMainStartTimestamp: stamp(2) })];
      const second = collector({ STATE_DIRECTORY });
      for (const minute of [2, 3]) {
        await cycle(second, minute);
        expect(changes(second)).toHaveLength(1);
        expect(changes(second)[0]).toMatchObject(incident);
        const view = new SnapshotKeeper();
        view.ingest(status(second), Date.now());
        expect(stateOf(view.view().nodes.find((n) => n.id === "ops-scripts/script/backup-check")!, Date.now())).toBe("unknown");
      }
      machine = [script("backup-check", { ...(code ? failed(code) : {}), ExecMainStartTimestamp: stamp(2) })];
      await cycle(second, 4);
      expect(changes(second)).toHaveLength(code ? 1 : 2);
      expect(changes(second)[0]).toMatchObject({ title: `backup check: ${title}`, level, occurredAt: at(code ? 1 : 4) });
    });

  it("a machine restart is no recovery either, and a script that never ran and then fails is news", async () => {
    const c = collector();
    machine = [script("a", failed(21)), script("b", { ExecMainStartTimestamp: "" })];
    await cycle(c, 0);
    machine = [script("a", { ExecMainStartTimestamp: "" }), script("b", failed(2))];
    await cycle(collector(), 1); // reads the same machine with no memory: nothing to compare with
    await cycle(c, 1);
    expect(changes(c).map((i) => i.title)).toEqual(["b: има проблем"]);
  });

  it.each([["nightly@eu", "nightly_eu"], [`${"x".repeat(80)}-one`, `${"x".repeat(80)}-two`], ["a@b", "a+b"]])(
    "two timers never share a row, in either order: %s and %s", async (bad, good) => {
      for (const flip of [false, true]) {
        machine = [script(bad, failed(21)), script(good)];
        if (flip) machine.reverse();
        const c = collector();
        await cycle(c, 0);
        const view = new SnapshotKeeper();
        view.ingest(status(c), Date.now());
        expect(view.rejected).toBe(0);
        const rows = view.view().nodes.filter((n) => n.kind === "script" && n.exitCode !== undefined);
        expect(rows).toHaveLength(2);
        expect(rows.filter((n) => n.state === "blocked").map((n) => n.exitCode)).toEqual([21]);
      }
      expect((await read())[good]?.id ?? "changed").toBe(/^[\w-]{1,80}$/.test(good) ? `ops-scripts/script/${good}` : "changed"); // plain names keep their id
    });

  it("a silent systemd: old rows age, it is said out loud, and it is no proof about other systems", async () => {
    let up = true;
    const c = collector({ COOLIFY_URL: "http://127.0.0.1:1", COOLIFY_KEY: "k" }, (args) => (up ? show(args) : Promise.reject(new Error("x"))));
    for (let m = 0; m <= FAILS; m++) await cycle(c, m);
    // Only this machine answers, so the network may be down: Coolify is not called stopped.
    expect(status(c).nodes.filter((n) => n.state === "blocked")).toEqual([]);
    expect(status(c).nodes.filter((n) => n.id === "ops-scripts")).toHaveLength(1);
    up = false;
    for (let m = 5; m < 5 + FAILS; m++) await cycle(c, m);
    expect(status(c).nodes.find((n) => n.id === "ops-scripts/script/backup-check")).toMatchObject({ observedAt: at(FAILS) });
    expect(feed(c).items.map((i) => i.title)).toContain("Няма данни от скриптовете");
  });
});

describe("changes", () => {
  const row = (id: string, state: "ok" | "blocked" | "stopped", extra: object = {}) => ({ id, state, label: id, observedAt: at(0), kind: "mcp" as const, ...extra });

  it("other parts go to diagnostics, small errors do not, and a system without a label gets its name", () => {
    const c = new Changes();
    c.note([row("mcp", "ok"), row("coolify", "ok", { label: undefined }), row("small", "ok")], () => "Coolify");
    c.note([row("mcp", "blocked", { blockedReason: "Изтекъл достъп." }), row("coolify", "blocked", { label: undefined }), row("small", "ok", { issues: 3 })], () => "Coolify");
    expect(c.items.map((i) => [i.channel, i.title, i.body])).toEqual([
      ["diagnostics", "Coolify: има проблем", undefined], ["diagnostics", "mcp: има проблем", "Изтекъл достъп."],
    ]);
  });

  it("stopped is a statistic: no message, no red, and no proof that a problem is solved", () => {
    const c = new Changes();
    const seen = (state: "ok" | "blocked" | "stopped") => { c.note([row("site", state)], String); return c.items.map((i) => [i.title, i.level]); };
    seen("ok");
    expect(seen("stopped")).toEqual([]);
    expect(seen("ok")).toEqual([]);
    expect(seen("blocked")).toEqual([["site: има проблем", "blocked"]]);
    expect(seen("stopped")).toEqual([["site: има проблем", "attention"]]);
    expect(seen("ok")).toEqual([["site: отново е наред", "info"], ["site: има проблем", "attention"]]);
  });

  it("a new fault after a stop is a new message, also over a restart", () => {
    let c = new Changes();
    const seen = (state: "ok" | "blocked" | "stopped", minute: number) => c.note([row("site", state, { observedAt: at(minute) })], String);
    seen("ok", 0); seen("blocked", 1); seen("stopped", 2);
    const memory = JSON.parse(JSON.stringify(c.memory)) as typeof c.memory;
    c = new Changes();
    c.restore(memory);
    seen("blocked", 3); seen("blocked", 4);
    expect(c.items.map((i) => [i.level, i.occurredAt])).toEqual([["blocked", at(3)], ["attention", at(1)]]);
    seen("ok", 5);
    expect(c.items.map((i) => i.title)).toEqual(["site: отново е наред", "site: има проблем", "site: има проблем"]);
  });

  it("reads the memory of the version before", () => {
    const c = new Changes();
    c.restore({ known: [["site", "blocked"]], items: [] });
    c.note([row("site", "ok")], String);
    expect(c.items.map((i) => i.title)).toEqual(["site: отново е наред"]);
  });

  it("is bounded per channel, so a noisy one cannot push out the other", () => {
    const c = new Changes();
    const id = `archestra/mcp/${"x".repeat(100)}`;
    c.note([row("s", "ok", { kind: "script" })], String);
    c.note([row("s", "blocked", { kind: "script" })], String);
    for (let i = 0; i < 300; i++) c.note([row(id, i % 2 ? "blocked" : "ok", { observedAt: at(i) })], String);
    expect(c.items.filter((i) => i.channel === "diagnostics")).toHaveLength(100);
    expect(c.items.filter((i) => i.channel === "scripts")).toHaveLength(1);
    expect(Math.max(...c.items.map((i) => i.id.length))).toBeLessThanOrEqual(120);
  });
});

describe("the same message sent again", () => {
  const item = (id: string, minute: number, extra: object = {}) => ({ id, channel: "alerts" as const, level: "blocked" as const, title: "Researcher спря", source: "Archestra", occurredAt: at(minute), ...extra });

  it("is one message with a count and its newest time, and a different one stays apart", () => {
    const seen = dedupe([item("c", 3), item("b", 2), item("x", 1, { body: "Друга причина" }), item("a", 0)]);
    expect(seen.map((i) => [i.id, i.times, i.occurredAt])).toEqual([["c", 3, at(3)], ["x", 1, at(1)]]);
  });
});

describe("scripts: the words", () => {
  const node = (extra: Partial<NodeView>): NodeView => ({ id: "s", parentId: null, kind: "script", label: "s", state: "ok", observedAt: at(0), active: false, issues: 0, lastUsedAt: at(-5), ...extra });

  it("says how the last run ended", () => {
    expect(runText(node({ exitCode: 0 }), T0)).toBe("Мина успешно");
    expect(runText(node({ exitCode: 10, issues: 1 }), T0)).toBe("Откри проблем");
    expect(runText(node({ state: "blocked", exitCode: 21 }), T0)).toBe("Грешка, код 21");
    expect(runText(node({ state: "blocked" }), T0)).toBe("Има проблем");
    expect(runText(node({ exitCode: 0, observedAt: at(-10) }), T0)).toBe("Неизвестно"); // old good news is not good news
    expect(runText(node({ lastUsedAt: undefined }), T0)).toBe("Неизвестно"); // never finished a run
    expect(stateOf(node({ kind: "agent", lastUsedAt: undefined }), T0)).toBe("ok");
    expect([untilText(at(5), T0), untilText(at(120), T0), untilText(at(-3), T0)]).toEqual(["след 5 мин", "след 2 часа", "Очаквано преди 3 мин · няма нов час"]);
  });

  it("puts trouble first and other kinds out", () => {
    const nodes = [node({ id: "z" }), node({ id: "stale", observedAt: at(-10) }), node({ id: "found", issues: 1 }), node({ id: "bad", state: "blocked" }), node({ id: "agent", kind: "agent", state: "blocked" })];
    const { trouble, fine } = scriptsOf(nodes, T0);
    expect([trouble.map((n) => n.id), fine.map((n) => n.id)]).toEqual([["bad", "found", "stale"], ["z"]]);
    expect(stateOf(trouble[2]!, T0)).toBe("unknown");
  });
});
