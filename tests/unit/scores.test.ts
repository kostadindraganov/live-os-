import { randomUUID } from "node:crypto";
import { afterEach, expect, it, vi } from "vitest";
import { parseBreakdown, readAudit, readAuditGateway } from "../../collector/audit.mts";
import { Collector } from "../../collector/collector.mts";
import { readConfig } from "../../collector/config.mts";
import { readRatings } from "@/server/audit";
import { SnapshotKeeper } from "@/server/keepers";
import { auditAge, oldAudit, tone, visibleScores } from "@/lib/scores";

const t = Date.parse("2026-10-01T05:00:00Z");
const auditedAt = new Date(t - 86_400_000).toISOString();
const target = { url: "https://audit.invalid/records", key: randomUUID() };
const sample = (entries: unknown[]) => ({ version: 1, source: "audit-agent", table: "evolution_scores", auditedAt, entries });
const good = { subject: "system", score: 8.2, basis: "Проверки", factors: [{ label: "Резултати", score: 10 }] };
afterEach(() => vi.unstubAllGlobals());

it("colours a score by its value only", () => {
  expect([0, 4.99, 5, 6.99, 7, 7.99, 8, 10].map(tone)).toEqual(["low", "low", "mid", "mid", "mid", "mid", "high", "high"]);
});
it("colours the values of a breakdown by the same bands: 7 up to 8 stays yellow", () => {
  expect([4.2, 6.1, 7, 8, 8.43].map(tone)).toEqual(["low", "mid", "mid", "high", "high"]);
});
it("shows compact audit age independently of the stale threshold", () => {
  const hour = 3_600_000;
  const elapsed = (hours: number) => new Date(t - hours * hour).toISOString();
  expect(auditAge(elapsed(23), t)).toBeNull();
  expect(auditAge(elapsed(24), t)).toBe("преди 24 часа");
  expect(auditAge(elapsed(45), t)).toBe("преди 45 часа");
  expect(auditAge(elapsed(48), t)).toBe("преди 2 дни");
  const audit = readRatings({ ...sample([good]), auditedAt: elapsed(73) }, t)!;
  expect(auditAge(audit.auditedAt, t)).toBe("преди 3 дни");
  expect(oldAudit(audit, t)).toBe(false);
  expect(oldAudit(audit, t + 24 * hour)).toBe(true);
});
it("an audit of today is shown in the morning, each agent under its own id", async () => {
  vi.stubGlobal("fetch", async (_url: string, opts: RequestInit) => {
    const { id } = JSON.parse(String(opts.body)) as { id?: number };
    return Response.json({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text: JSON.stringify({ records: [
      { fields: { date: "2026-10-01", section: "system", score: 6.8 } }, { fields: { date: "2026-10-01", section: "ops", score: 4 } },
      { fields: { date: "2026-09-21", section: "brain", score: 9 } },
    ] }) }] } });
  });
  const audit = readRatings(await readAuditGateway({ url: "https://gateway.invalid", key: "" }, "g", new Map([["ops", "archestra/agent/ops-watcher"]])), t);
  expect(audit?.scores).toMatchObject({ system: { score: 6.8 } });expect(audit?.scores.brain).toBeUndefined();
  expect(audit?.agents).toMatchObject([{ nodeId: "archestra/agent/ops-watcher", score: 4 }]);
});
it("selects only Jarvis by default and keeps all three core subjects with any bot choice", () => {
  expect(visibleScores(1)).toEqual(["system", "brain", "agents", "jarvis"]);
  expect(visibleScores(0)).toEqual(["system", "brain", "agents"]);
  expect(visibleScores(15).slice(3)).toEqual(["jarvis", "nod", "openmausbot", "qm"]);
});
it("keeps zero and ten, rejects out-of-range, duplicate, text, undated and mixed scores without substitutions", () => {
  const audit = readRatings(sample([good, { subject: "brain", score: 0 }, { subject: "agents", score: 10 },
    { subject: "agent", nodeId: "a", score: 4 }, { subject: "agent", nodeId: "a", score: 5 }, { subject: "agent", score: 6 },
    { subject: "jarvis", score: -1 }, { subject: "nod", score: 11 }, { subject: "openmausbot", score: "4" },
    { subject: "qm", score: 8, auditedAt: new Date(t).toISOString() }]), t);
  expect(Object.keys(audit!.scores)).toEqual(["system", "brain", "agents"]);
  expect(audit?.scores.brain?.score).toBe(0); expect(audit?.scores.agents?.score).toBe(10);
  expect(audit?.partial).toBe(true);expect(audit?.agents).toEqual([]);
  for (const invalid of [undefined, "", "2026-02-30T00:00:00Z", new Date(t + 1).toISOString()]) {
    expect(readRatings({ ...sample([good]), auditedAt: invalid }, t)).toBeNull();
  }
  expect(readRatings({ ...sample([good]), source: "status" }, t)).toBeNull();
  expect(readRatings(sample([{ subject: "brain", score: 4 }, { subject: "brain", score: -1 }]), t)).toBeNull();
});
it("an invalid, lost or older audit cannot spoil the map or be presented as a new rating", () => {
  const keeper = new SnapshotKeeper();let n = 0;
  const accept = (audit: unknown) => keeper.ingest({ version: 1, generatedAt: new Date(t + n++).toISOString(), nodes: [], audit }, t + n);
  accept(sample([good])); expect(keeper.audit?.scores.system?.score).toBe(8.2);
  expect(accept({ ...sample([good]), auditedAt: new Date(t - 100_000_000).toISOString() })).toBe(true);
  expect(keeper.audit).toBeNull(); expect(keeper.rejected).toBe(0);
  accept(sample([{ subject: "agent", nodeId: "a", score: 2 }]));
  expect(keeper.audit?.scores).toEqual({});expect(keeper.audit?.agents[0]?.score).toBe(2);
  accept(undefined);expect(keeper.audit).toBeUndefined();
});
it("private collector to status: only whitelisted score fields; failures and missing connection are distinct", async () => {
  const raw = sample([{ ...good, basis: "sk-" + "z".repeat(22), raw: "omit-this" }]);
  const config = readConfig({ COLLECTOR_READ_KEY: randomUUID(), AUDIT_SCORES_URL: target.url, AUDIT_SCORES_KEY: target.key });
  vi.stubGlobal("fetch", async (url: string, opts: RequestInit) => {
    expect(url).toBe(target.url);expect(opts.method).toBe("GET");expect(opts.redirect).toBe("manual");
    return Response.json(raw);
  });
  const c = new Collector(config); await c.cycle();
  const status = c.documents!.status;
  expect(status.includes("omit-this")).toBe(false); expect(status.includes(target.key)).toBe(false);
  const keeper = new SnapshotKeeper(); keeper.ingest(JSON.parse(status));
  expect(keeper.audit?.scores.system?.basis).toBe("[скрито]");
  vi.stubGlobal("fetch", async () => Response.json({}, { status: 503 }));await c.cycle();
  expect(JSON.parse(c.documents!.status).audit).toBeNull();expect(c.problems).toEqual([]);
  const offline = new Collector({ ...config, audit: undefined });await offline.cycle();
  expect(JSON.parse(offline.documents!.status).audit).toBeUndefined();
});
it("a non-string node identity cannot turn a malformed agent entry into an aggregate", async () => {
  vi.stubGlobal("fetch", async () => Response.json(sample([{ ...good, nodeId: 29 }])));
  expect(readRatings(await readAudit(target), Date.now())).toBeNull();
});
it("reads every page of a single NocoDB view and rejects a run change during pagination", async () => {
  let mixed = false;
  const pages = vi.fn(async (url: string) => {
    const qs = new URL(url).searchParams;
    expect(qs.get("viewId")).toBe("published");expect(qs.get("fields")).toBe("auditedAt,subject,nodeId,score,scriptScore,ceiling,basis");
    const last = qs.get("offset") === "1";
    return Response.json({ list: [{ subject: last ? "brain" : "agents", auditedAt: mixed && last ? new Date(t).toISOString() : auditedAt, score: 6 }],
      pageInfo: { totalRows: 2, isLastPage: last } });
  });vi.stubGlobal("fetch", pages);
  expect((await readAudit(target, "published")).entries.length).toBe(2);
  mixed = true;await expect(readAudit(target, "published")).rejects.toThrow();
});
it("the audit reader gets its own credential, never one from the application or a query string", () => {
  const config = { COLLECTOR_READ_KEY: randomUUID(), AUDIT_SCORES_URL: target.url, AUDIT_SCORES_KEY: target.key };
  expect(() => readConfig({ ...config, AUDIT_SCORES_URL: target.url + "?extra=1" })).toThrow();
  expect(() => readConfig({ ...config, AUDIT_SCORES_KEY: config.COLLECTOR_READ_KEY })).toThrow();
  expect(() => readConfig({ ...config, AUDIT_SCORES_URL: "http://audit.invalid" })).toThrow();
});

it("accepts a published reduction, not an increase, a rubric override, a different table or a guessed average", () => {
  const official = sample([{ ...good, scriptScore: 9, ceiling: 8.5 }, { subject: "brain", score: 9, scriptScore: 8 },
    { subject: "jarvis", score: 8, ceiling: 7 }, { subject: "agent", nodeId: "a", score: 10 }]);
  const a = readRatings(official, t)!;
  expect(a.scores.system?.score).toBe(8.2);expect(a.scores.brain).toBeUndefined();expect(a.scores.jarvis).toBeUndefined();
  expect(a.scores.agents).toBeUndefined();expect(a.agents).toHaveLength(1);
  expect(readRatings({ ...official, table: "other" }, t)).toBeNull();
});
it("96 hours strictly; only two distinct consecutive ten-day cycles give 264 hours", () => {
  const current = Date.parse(auditedAt);const h = 3600000;
  const run = (hours: number[]) => readRatings({ ...sample([good]), previousAudits: hours.map((n) => new Date(current - n*h).toISOString()) }, t)!;
  for (const times of [[], [240], [240, 240], [240, 312], [72, 144], [0, 240, -1]]) {
    const a = run(times); expect(a.staleAfterHours).toBe(96);
    expect(oldAudit(a, current + 96*h)).toBe(false);expect(oldAudit(a, current + 96*h + 1)).toBe(true);
  }
  const ten = run([480, 240, 240]);expect(ten.cadenceVerified).toBe(true);expect(ten.staleAfterHours).toBe(264);
  expect(oldAudit(ten, current + 264*h)).toBe(false);expect(oldAudit(ten, current + 264*h + 1)).toBe(true);
});
it("a private dates view supplies only prior publication times, never scores to backfill the current run", async () => {
  const date = (n: number) => new Date(Date.parse(auditedAt) - n * 86400000).toISOString();
  vi.stubGlobal("fetch", async (url: string) => {
    const qs = new URL(url).searchParams;
    const history = qs.get("viewId") === "previous";
    if (history) expect(qs.get("fields")).toBe("auditedAt");
    const list = history ? [0, 10, 10, 20].map((n) => ({ auditedAt: date(n), subject: "brain", score: 9 })) : [{...good, auditedAt}];
    return Response.json({ list, pageInfo: { totalRows: list.length, isLastPage: true } });
  });
  const a = readRatings(await readAudit(target, "published", "previous"), t)!;
  expect(a.staleAfterHours).toBe(264);expect(a.scores.brain).toBeUndefined();
});

it("the NocoDB reader actually requests the script score and ceiling before accepting a row", async () => {
  vi.stubGlobal("fetch", async (url: string) => {
    const fields = new Set(new URL(url).searchParams.get("fields")!.split(","));
    const raw = { auditedAt, subject: "brain", score: 9, scriptScore: 8, ceiling: 7 };
    const list = [Object.fromEntries(Object.entries(raw).filter(([k]) => fields.has(k)))];
    return Response.json({ list, pageInfo: { totalRows: 1, isLastPage: true } });
  });
  expect(readRatings(await readAudit(target, "published"), t)).toBeNull();
});

it("reads the script breakdown from the Register note, drops a malformed one whole", async () => {
  const note = JSON.stringify({ v: 1, scriptScore: 7.38, ceiling: 7.38, basis: "Скрипт, UNKNOWN = 2",
    factors: [{ label: "Правила (UNKNOWN)", score: 5 }, { label: "Точност", score: 8 }] });
  expect(parseBreakdown(note)?.factors).toHaveLength(2);
  expect(parseBreakdown("{broken")).toBeUndefined();
  expect(parseBreakdown(JSON.stringify({ v: 1, scriptScore: 99, ceiling: 7, basis: "x", factors: [{ label: "a", score: 1 }] }))).toBeUndefined();
  expect(parseBreakdown("plain evidence text")).toBeUndefined();
  vi.stubGlobal("fetch", async (_url: string, opts: RequestInit) => {
    const { id } = JSON.parse(String(opts.body)) as { id?: number };
    return Response.json({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text: JSON.stringify({ records: [
      { fields: { date: "2026-10-01", section: "jarvis", score: 7.3, note } },
      { fields: { date: "2026-10-01", section: "system", score: 6.8, note: "{broken" } },
    ] }) }] } });
  });
  const audit = readRatings(await readAuditGateway({ url: "https://gateway.invalid", key: "" }, "g", new Map()), t);
  expect(audit?.scores.jarvis).toMatchObject({ score: 7.3, scriptScore: 7.38, ceiling: 7.38 });
  expect(audit?.scores.jarvis?.factors).toHaveLength(2);
  expect(audit?.scores.system).toMatchObject({ score: 6.8 });
  expect(audit?.scores.system?.factors).toBeUndefined();
});
