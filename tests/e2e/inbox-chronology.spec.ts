import { expect, test } from "@playwright/test";
import type { ApprovalView } from "@/lib/approvals";
import { login } from "./helpers";

test("display only: waiting deadlines ascend, history uses the real event time and missing decisions have no invented time", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await login(page, "", "/approvals");
  await page.waitForLoadState("networkidle");
  const base = Date.now();
  const time = (minutes: number) => new Date(base + minutes * 60_000).toISOString();
  const request = (id: string, status: ApprovalView["status"], ends: number, decided?: number): ApprovalView => ({
    id, agent: "QA", digest: "local", tool: "demo__read", access: "read", reason: "Тест на изгледа", task: { id, title: `Задача ${id}` },
    requestedAt: time(-120), expiresAt: time(ends), decidedAt: decided === undefined ? null : time(decided), status, barrier: null,
  });
  const items = [request("old", "denied", 20, -60), request("late", "pending", 80), request("now", "pending", 5),
    request("unknown", "approved", 30), request("elapsed", "pending", -25), request("recent", "approved", 60, -1), request("past", "expired", -30)];
  const writes: string[] = [];
  await page.route("**/api/approvals**", (route) => {
    if (route.request().method() !== "GET") { writes.push(route.request().method()); return route.abort(); }
    return route.fulfill({ json: { mode: "mock", source: { state: "ok", generatedAt: time(0), rejected: 0 }, serverNow: time(0), items } });
  });
  await page.evaluate(() => window.dispatchEvent(new Event("liveos:refresh")));
  const waiting = page.locator("main article[data-request]");
  await expect(waiting).toHaveCount(2);
  await expect(waiting.first()).toHaveAttribute("data-request", "now");
  await expect(page.getByRole("main")).toContainText("до 24 часа");
  const history = page.locator("[data-past]");
  await expect(history.locator("summary")).toHaveText("Решени: 3 · Изтекли: 2");
  await history.locator("summary").click();
  expect(await history.locator("[data-request]").evaluateAll((all) => all.map((e) => e.getAttribute("data-request")))).toEqual(["recent", "elapsed", "past", "old", "unknown"]);
  await expect(history.locator('[data-status="expired"]')).toHaveCount(2);
  await expect(history.locator('[data-request="elapsed"] time')).toHaveAttribute("datetime", time(-25));
  await expect(history.locator('[data-request="unknown"] time')).toHaveCount(0);
  await expect(history.getByRole("button")).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBe(0);
  await history.screenshot({ path: "test-results/shots/history-375.png" });
  expect(writes).toEqual([]);
});
