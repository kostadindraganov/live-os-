import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { Certificates, readFacts } from "../../collector/facts.mts";
import { readConfig } from "../../collector/config.mts";
import { type Supply, judge, judgeAll } from "@/lib/supplies";
import { readSupplies } from "@/server/supplies";

const T0 = Date.parse("2026-12-25T20:00:00Z");
const DAY = 86_400_000;
const iso = (t: number) => new Date(t).toISOString();
const row = (extra: Partial<Supply> = {}): Supply => ({ id: "x/1", kind: "credits", label: "X", source: "проверка", checkedAt: iso(T0 - 3_600_000), ...extra });
const say = (extra: Partial<Supply>) => { const { tone, text } = judge(row(extra), T0); return [tone, text]; };

describe("what one row may claim", () => {
  it("dates", () => {
    expect(say({ kind: "bonus", expiresAt: "2027-01-02T23:59:59+02:00" })).toEqual(["soon", "Остават 8 дни"]);
    expect(say({ kind: "bonus", expiresAt: iso(T0 + 1 * DAY) })).toEqual(["soon", "Остават 1 ден"]);
    expect(say({ expiresAt: iso(T0 + 3_600_000) })).toEqual(["soon", "Изтича днес"]);
    expect(say({ expiresAt: iso(T0 - 1) })).toEqual(["problem", "Изтече"]);
    expect(say({ kind: "subscription", renews: true, expiresAt: iso(T0 + 30 * DAY) })).toEqual(["fine", "Подновява се след 30 дни"]);
    expect(say({ kind: "subscription", renews: true, expiresAt: iso(T0 + 5 * DAY) })).toEqual(["soon", "Подновява се след 5 дни"]);
    expect(say({ kind: "certificate", renews: true, expiresAt: iso(T0 + 70 * DAY) })).toEqual(["fine", "Валиден още 70 дни"]);
    expect(say({ kind: "certificate", renews: true, expiresAt: iso(T0 + 9 * DAY) })).toEqual(["soon", "Не се е подновил. Валиден още 9 дни"]);
    expect(say({ kind: "certificate", renews: true, expiresAt: iso(T0 + 1 * DAY) })[0]).toBe("problem");
  });

  it("counts calendar days in Sofia, not blocks of 24 hours and not UTC dates", () => {
    const left = (now: string, expiresAt: string) => judge(row({ expiresAt, checkedAt: now }), Date.parse(now)).days;
    // Under 48 hours away, yet the day after tomorrow on the calendar: the old count said 1.
    expect(left("2026-12-29T14:00:00+02:00", "2026-12-31T00:00:00+02:00")).toBe(2);
    // 00:30 in Sofia is still the 29th in UTC.
    expect(left("2026-12-29T22:30:00Z", "2026-12-31T12:00:00+02:00")).toBe(1);
    // The deadline's own UTC date is the 31st, in Sofia it is already 1 January.
    expect(left("2026-12-29T12:00:00+02:00", "2026-12-31T23:30:00Z")).toBe(3);
    // Summer time is UTC+3, and the night the clock moves is still one day.
    expect(left("2027-06-30T21:30:00Z", "2027-07-02T12:00:00+03:00")).toBe(1);
    expect(left("2027-03-27T12:00:00+02:00", "2027-03-28T12:00:00+03:00")).toBe(1);
    expect(left("2026-12-29T00:10:00+02:00", "2026-12-29T23:50:00+02:00")).toBe(0);
    // Passed earlier today is over, not "today".
    expect(left("2026-12-29T15:00:00+02:00", "2026-12-29T09:00:00+02:00")).toBe(-1);
    expect(left("2026-12-29T15:00:00+02:00", "2026-12-27T09:00:00+02:00")).toBe(-2);
  });

  it("amounts: low, empty, plenty", () => {
    expect(say({ left: 9, total: 100, unit: "кредита" })).toEqual(["soon", "Остават 9 от 100 кредита"]);
    expect(say({ left: 61, total: 100 })).toEqual(["fine", "Остават 61 от 100"]);
    expect(say({ left: 0, total: 100 })).toEqual(["problem", "Свърши"]);
    expect(say({ left: 151_000_000, total: 200_000_000, unit: "токена" })[1]).toBe("Остават 151 млн. от 200 млн. токена");
  });

  it("an old amount raises nothing and calms nothing, an old date still holds", () => {
    const checkedAt = iso(T0 - 5 * DAY);
    expect(say({ left: 0, total: 100, checkedAt })).toEqual(["unread", "Последно известно 0 от 100"]);
    expect(say({ left: 90, total: 100, checkedAt })[0]).toBe("unread");
    expect(say({ kind: "bonus", expiresAt: iso(T0 + 3 * DAY), checkedAt })).toEqual(["soon", "Остават 3 дни"]);
  });

  it("warns at the daily boundary and distinguishes a 45h-old balance from a future expiry", () => {
    expect(say({ left: 9, checkedAt: iso(T0 - DAY + 1) })[1]).toBe("Остават 9");
    for (const hours of [24, 45, 48]) {
      const checkedAt = iso(T0 - hours * 3_600_000);
      expect(say({ left: 9, checkedAt })).toEqual(["unread", "Последно известно 9"]);
      expect(say({ left: 9, checkedAt, expiresAt: iso(T0 + DAY) })[0]).toBe("soon");
    }
  });

  it("without a check nothing is claimed, whatever the row says", () => {
    expect(say({ left: 100, total: 100, checkedAt: undefined })).toEqual(["unread", "Не се чете"]);
    expect(say({ checkedAt: undefined, unread: "Акаунтът не отговори." })).toEqual(["unread", "Акаунтът не отговори."]);
    expect(say({})).toEqual(["unread", "Не се чете"]);
  });

  it("paid access where only free is allowed is a problem, however much is left", () => {
    expect(say({ kind: "quota", tier: "paid", left: 100, total: 100 })).toEqual(["problem", "Включен е платен достъп"]);
    expect(say({ kind: "quota", tier: "free" })).toEqual(["fine", "Само безплатно"]);
  });

  it("the most urgent is first, and a kind that nobody reports is named", () => {
    const { rows, missing } = judgeAll({ file: "ok", rejected: 0, rows: [
      row({ id: "a", left: 50, total: 100 }), row({ id: "b", kind: "bonus", expiresAt: iso(T0 + 8 * DAY) }), row({ id: "c", kind: "bonus", expiresAt: iso(T0 + 2 * DAY) }), row({ id: "d", kind: "quota", tier: "paid" }),
      // Kostadin does not want certificate validity shown here, however urgent it is.
      row({ id: "e", kind: "certificate", renews: true, expiresAt: iso(T0 + 1 * DAY) }),
    ] }, T0);
    expect(rows.map((r) => r.supply.id)).toEqual(["d", "c", "b", "a"]);
    expect(missing).toEqual(["subscription"]);
    expect(judgeAll(undefined, T0).missing).toHaveLength(4);
  });
});

describe("what the site takes", () => {
  it("bad rows and checks from the future are counted, extra fields and keys never pass", () => {
    const got = readSupplies({ file: "ok", rows: [{ ...row(), apiKey: "LEAK" }, { ...row({ id: "x/2" }), source: `token=${"a".repeat(20)}` }, { id: "x/3" }, row({ id: "x/4", checkedAt: iso(T0 + DAY) }), row({ id: "x/5", left: -1 })] }, T0)!;
    expect([got.rows.map((r) => r.id), got.rejected]).toEqual([["x/1", "x/2"], 3]);
    expect(JSON.stringify(got)).not.toMatch(/LEAK|aaaaaaaa/);
  });
  it("not sent and unreadable are two different things", () => {
    expect(readSupplies(undefined, T0)).toBeUndefined();
    expect(readSupplies("x", T0)).toBeNull();
  });
  it("takes the documented example word for word", () => {
    const doc = JSON.parse(/```json\n([\s\S]*?)```/.exec(readFileSync("docs/SUPPLIES.md", "utf8"))![1]!);
    expect(readSupplies({ file: "ok", rows: doc.rows }, T0)).toMatchObject({ rejected: 0, rows: { length: 4 } });
  });
});

describe("collector", () => {
  it("tells a missing file, a broken one and a good one apart", async () => {
    const dir = mkdtempSync(join(tmpdir(), "facts-"));
    expect((await readFacts(null, "supplies")).state).toBe("missing");
    expect((await readFacts(dir, "supplies")).state).toBe("missing");
    writeFileSync(join(dir, "supplies.json"), '{"version":1,"rows":[');
    expect((await readFacts(dir, "supplies")).state).toBe("unreadable");
    writeFileSync(join(dir, "supplies.json"), " ".repeat(300_000));
    expect((await readFacts(dir, "supplies")).state).toBe("unreadable");
    writeFileSync(join(dir, "supplies.json"), '{"version":1,"rows":[{"id":"a"}]}');
    expect(await readFacts(dir, "supplies")).toEqual({ state: "ok", rows: [{ id: "a" }] });
  });

  it("looks at certificates four times a day, sooner after a failure, and keeps the date of the last real look", async () => {
    let down = false;
    const look = vi.fn(async (host: string) => { if (down || host === "off.test") throw new Error("no"); return iso(T0 + 60 * DAY); });
    const c = new Certificates(["on.test"], look);
    expect(await c.read(T0)).toMatchObject([{ id: "certificate/on.test", checkedAt: iso(T0), expiresAt: iso(T0 + 60 * DAY) }]);
    await c.read(T0 + 60_000);
    expect(look).toHaveBeenCalledTimes(1);
    down = true;
    expect(await c.read(T0 + DAY)).toMatchObject([{ checkedAt: iso(T0) }]);
    await c.read(T0 + DAY + 11 * 60_000);
    expect(look).toHaveBeenCalledTimes(3);
    const [off] = await new Certificates(["off.test"], look).read(T0);
    expect(off).toMatchObject({ unread: expect.any(String) });
    expect(off).not.toHaveProperty("checkedAt");
  });

  it("refuses a relative folder and anything that is not a host name", () => {
    const base = { COLLECTOR_READ_KEY: "r".repeat(40) };
    expect(readConfig({ ...base, COLLECTOR_CERT_HOSTS: "A.test, b.test,a.test" }).certificateHosts).toEqual(["a.test", "b.test"]);
    expect(() => readConfig({ ...base, COLLECTOR_FACTS_DIR: "facts" })).toThrow();
    expect(() => readConfig({ ...base, COLLECTOR_CERT_HOSTS: "https://a.test/x" })).toThrow();
  });
});
