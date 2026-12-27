import { expect, test, type Page } from "@playwright/test";
import type { ChannelView, MessageView } from "@/lib/contract";
import { login } from "./helpers";

type Channel = "reports" | "learning" | "alerts";
async function show(page: Page, channel: Channel, messages: Partial<MessageView>[]) {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.clock.install();
  await login(page, "", `/channels/${channel}`);
  await page.waitForLoadState("networkidle");
  const endpoint = `/api/channels/${channel}`;
  const base: ChannelView = await (await page.request.get(endpoint)).json();
  const items = messages.map((m, i): MessageView => ({ id: `notify/qa-${i}`, level: "info", channel, source: "Проверка", times: 1,
    occurredAt: base.serverNow, title: `Измерване ${i}`, ...m }));
  await page.route(`**${endpoint}`, (r) => r.fulfill({ json: { ...base, items } }));
  const update = page.waitForResponse(`**${endpoint}`);
  await page.clock.fastForward(30_000);
  await update;
  await expect(page.getByRole("article").first()).toContainText(items[0]!.title);
}

test("reports: search the whole delivered window, page, open and return without losing the filter", async ({ page }) => {
  await show(page, "reports", Array.from({ length: 23 }, (_, i) => ({ title: `Измерване ${i}`, source: i % 2 ? "Втори" : "Първи",
    body: i === 22 ? "Само тук е посочено търсеното събитие." : undefined, level: i === 22 ? "attention" : "info", nodeId: i === 22 ? "brain" : undefined })));
  const rows = page.getByRole("article");
  await expect(rows).toHaveCount(10);
  await page.getByLabel("Източник", { exact: true }).selectOption("Първи");
  await page.getByRole("button", { name: "Следваща", exact: true }).click();
  await expect(rows).toHaveCount(2);
  await expect(rows.last()).toContainText("Сега · Brain: Изправно");
  await rows.last().getByRole("button", { name: "Отвори доклада" }).click();
  await expect(page).toHaveURL(/entry=notify%2Fqa-22/);
  await expect(rows).toHaveCount(1);
  await expect(rows.getByRole("link", { name: "Виж Brain" })).toHaveAttribute("href", "/?node=brain");
  await expect(rows.getByRole("link", { name: "Към диагностиката" })).toHaveAttribute("href", "/channels/diagnostics");
  await page.getByRole("button", { name: /Към списъка/ }).click();
  await expect(rows).toHaveCount(2);
  await page.getByRole("searchbox").fill("ТЪРСЕНОТО");
  await expect(rows).toHaveCount(1);
  await page.getByLabel("Ниво на съобщението").selectOption("info");
  await expect(page.getByText("Няма съвпадения.")).toBeVisible();
  await page.getByRole("button", { name: "Изчисти филтрите" }).click();
  await rows.first().getByRole("button", { name: "Отвори доклада" }).click();
  await expect(page).toHaveURL(/entry=notify%2Fqa-0$/);
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText("Няма посочена система");
  await page.getByRole("button", { name: "Всички от Първи" }).click();
  await expect(page.getByText("Показани: 1–10 от 12")).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBe(0);
  await page.screenshot({ path: "test-results/shots/qa-reports-375.png" });
});

test("a lesson has a real end and only its explicit safe source opens in another tab", async ({ page }) => {
  const body = "Първа част. ".repeat(30) + "\n## Проверка\nИзточник: https://example.org/guide\nhttp://example.org/test\nКрай.";
  await show(page, "learning", [{ body }]);
  const row = page.getByRole("article");
  await row.getByRole("button", { name: "Покажи целия получен текст" }).click();
  await expect(row).toContainText("Край.");
  await expect(row.locator('a[target="_blank"]')).toHaveCount(1);
  await expect(row.locator('a[target="_blank"]')).toHaveText("Източник: example.org");
  await expect(row.locator("strong")).toHaveText("Проверка");
  await expect(row.locator('a[target="_blank"]')).toHaveAttribute("rel", "noopener noreferrer");
  await expect(row.locator('a[target="_blank"]')).toHaveAttribute("href", "https://example.org/guide");
  await row.getByRole("button", { name: "Отвори урока" }).click();
  await expect(row).toContainText("Край.");
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBe(0);
});

test("an explicit test may be filtered; the alarm counter and critical event remain", async ({ page }) => {
  await show(page, "alerts", [{ title: "[Test] Проба", level: "attention" }, { title: "[Test] Критичен", level: "blocked" }]);
  const current = page.getByRole("link", { name: /Критични сега:/ });
  await expect(current).toHaveAttribute("href", "/channels/diagnostics");
  await expect(current).toContainText("Researcher");
  const count = page.locator("[data-alarms]");
  await expect(count).toContainText("2 аларми");
  await page.getByLabel(/Скрий маркираните тестове/).check();
  await expect(page.getByRole("article")).toHaveCount(1);
  await expect(page.getByRole("article")).toContainText("Критичен");
  await expect(count).toContainText("2 аларми");
});
