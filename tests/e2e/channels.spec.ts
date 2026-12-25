import { type Page, expect, test } from "@playwright/test";
import type { StatusView } from "@/lib/contract";
import { login } from "./helpers";

const EMPTY = "http://localhost:3103";
const overflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - innerWidth);

test("phone: the rest of the navigation is behind one button and nothing is cut off", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await login(page);
  const nav = page.getByRole("navigation");
  const more = nav.getByRole("button", { name: "Още" });
  await more.click();
  await expect(more).toHaveAttribute("aria-expanded", "true");
  await page.screenshot({ path: "test-results/shots/phone-more.png" });
  await page.keyboard.press("Escape");
  await expect(nav.getByRole("link", { name: "Скриптове" })).toBeHidden();
  await expect(more).toBeFocused();
  await more.click();
  await page.getByTestId("verdict").click();
  await expect(more).toHaveAttribute("aria-expanded", "false");
  for (const name of ["Скриптове", "Диагностика"]) {
    await more.click();
    await nav.getByRole("link", { name }).click();
    await expect(page.getByRole("heading", { level: 1, name })).toBeVisible();
    await expect(more).toHaveAttribute("aria-expanded", "false");
    await expect(more).toHaveAttribute("data-current", "true");
    expect(await overflow(page)).toBe(0);
  }
  await more.click();
  await nav.getByRole("link", { name: "Списък" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Всички системи" })).toBeVisible();
});

test("wider screens show all seven places in one row", async ({ page }) => {
  await login(page);
  for (const width of [640, 768, 1024, 1280, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    const links = page.getByRole("navigation").getByRole("link");
    await expect(links).toHaveCount(7);
    const boxes = await links.evaluateAll((all) => all.map((a) => { const r = a.getBoundingClientRect(); return { y: r.y, x: r.x, right: r.right, cut: a.scrollWidth > a.clientWidth }; }));
    expect(new Set(boxes.map((b) => b.y)).size, `${width}px`).toBe(1);
    expect(boxes.every((b, i) => !b.cut && b.right <= width && (i === 0 || b.x >= boxes[i - 1]!.right)), `${width}px`).toBe(true);
    expect(await overflow(page), `${width}px`).toBe(0);
    if (width >= 1024) {
      const top = await page.getByRole("button", { name: "Изход" }).evaluate((e) => e.getBoundingClientRect().y);
      expect(Math.abs(top - boxes[0]!.y), `${width}px, header in one row`).toBeLessThan(5);
    }
  }
});

test("scripts: trouble first, a tap opens the details, and they lead to the map", async ({ page }) => {
  await login(page, "", "/channels/scripts");
  const rows = page.locator("[data-script]");
  await expect(rows).toHaveCount(4);
  await expect(rows.nth(0)).toContainText("release-check");
  await expect(rows.nth(0)).toContainText("Грешка, код 21");
  await expect(rows.nth(1)).toContainText("Откри проблем");
  await expect(rows.nth(1)).toHaveAttribute("data-state", "ok"); // it did its job, so it is not red
  await expect(page.getByRole("heading", { name: "Наред 2" })).toBeVisible();
  await expect(page.getByText("Код от последното пускане").first()).toBeHidden();
  await rows.nth(0).locator("summary").click();
  await expect(rows.nth(0)).toContainText("Следващо пускане");
  await expect(rows.nth(0)).toContainText(/след 2[01] часа/);
  await expect(page.getByRole("article")).toHaveCount(2);
  await rows.nth(0).getByRole("link", { name: "Покажи на картата" }).click();
  await expect(page.getByTestId("node-panel")).toContainText("Скриптът спря с код 21");
  await expect(page.getByTestId("node-panel")).toContainText("Последно пускане");
});

test("an error is a red marker on its system and a line in the side panel", async ({ page }) => {
  await login(page);
  const building = page.locator('[data-node="ops-scripts"]');
  const badge = building.locator(".map-badge");
  await expect(badge).toHaveText(/^1 спрени$/);
  expect(await badge.evaluate((e) => getComputedStyle(e).backgroundColor)).toBe("rgb(196, 22, 42)");
  const panel = page.getByRole("complementary", { name: "Подробности" });
  await expect(panel.locator('[data-trouble="blocked"]')).toContainText("release-check");
  await building.click();
  await page.getByTestId("node-panel").getByRole("button", { name: /^release-check/ }).click();
  await expect(page.getByTestId("node-panel")).toContainText("Скриптът спря с код 21");
});

test("the side panel folds what is not stopped, and finds it open on the way back", async ({ page }) => {
  await login(page);
  const issues = page.locator('[data-trouble="issues"]');
  await expect(issues.getByRole("button", { name: /^Ops Watcher/ })).toHaveCount(0);
  await issues.locator("summary").click();
  await issues.getByRole("button", { name: /^Ops Watcher/ }).press("Enter");
  await expect(page.getByRole("heading", { level: 2, name: "Ops Watcher" })).toBeFocused();
  await page.getByRole("button", { name: "Затвори" }).press("Enter");
  await expect(issues.getByRole("button", { name: /^Ops Watcher/ })).toBeFocused();
});

test("many errors: the first screen shows six, Диагностика shows all", async ({ page }) => {
  await page.clock.install();
  await login(page);
  const body = (await (await page.request.get("/api/status")).json()) as StatusView;
  await page.route("**/api/status", (route) => route.fulfill({
    json: { ...body, nodes: body.nodes.map((n) => (n.kind === "mcp" ? { ...n, state: "blocked", blockedReason: "Изтекъл достъп." } : n)) },
  }));
  await page.clock.runFor(31_000);
  const blocked = page.locator('[data-trouble="blocked"]');
  await expect(blocked.getByRole("button")).toHaveCount(6);
  await expect(blocked).toContainText("Още 16 са в Диагностика.");
  await page.getByRole("link", { name: "Виж Диагностика" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Диагностика" })).toBeVisible();
  await expect(blocked.getByRole("link")).toHaveCount(22);
  await blocked.getByRole("link", { name: /^Vercel/ }).click();
  await expect(page.getByTestId("node-panel")).toContainText("Изтекъл достъп.");
});

test("Диагностика says whether the data arrives, and claims nothing without it", async ({ page }) => {
  await page.clock.install();
  await login(page, "", "/channels/diagnostics");
  const main = page.getByRole("main");
  await expect(main).toContainText("Карта и системи. Обновено");
  await page.route("**/api/channels/diagnostics", (route) => route.abort());
  await page.clock.runFor(31_000);
  await expect(main).toContainText("Съобщения. Няма връзка с Live OS.");

  await login(page, EMPTY, "/channels/diagnostics");
  await expect(main).toContainText("Никоя система още не изпраща данни.");
  await expect(main).toContainText("Карта и системи. Не е свързано.");
  await expect(main).not.toContainText("Няма грешки.");
  await page.goto(`${EMPTY}/channels/scripts`);
  await expect(main).toContainText("Още никой скрипт не изпраща данни.");
});
