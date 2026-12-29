import { expect, test, type Page } from "@playwright/test";
import type { ChannelView, MessageView, StatusView } from "@/lib/contract";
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
  await expect(rows.last()).toContainText("Сега · Brain: С предупреждение");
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
  await expect(row).not.toContainText(/##|https?:\/\//);
  await row.getByRole("button", { name: "Отвори урока" }).click();
  await expect(row).toContainText("Край.");
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBe(0);
});

test("an explicit test may be filtered; the alarm counter and critical event remain", async ({ page }) => {
  await show(page, "alerts", [{ title: "[Test] Проба", level: "attention" }, { title: "[Test] Критичен", level: "blocked" }]);
  const current = page.getByRole("link", { name: /Проблеми сега:/ });
  await expect(current).toHaveAttribute("href", "/channels/diagnostics");
  await expect(current).toContainText("Researcher");
  const count = page.locator("[data-alarms]");
  await expect(count).toContainText("2 аларми");
  await page.getByLabel(/Скрий маркираните тестове/).check();
  await expect(page.getByRole("article")).toHaveCount(1);
  await expect(page.getByRole("article")).toContainText("Критичен");
  await expect(count).toContainText("2 аларми");
});

test("an empty alert feed does not conceal a critical Coolify node or invent a Notify message", async ({ page }) => {
  await login(page, "", "/channels/alerts");
  await page.waitForLoadState("networkidle");
  const status: StatusView = await (await page.request.get("/api/status")).json();
  const feed: ChannelView = await (await page.request.get("/api/channels/alerts")).json();
  const coolify = { ...status.nodes.find((n) => n.id === "coolify")!, state: "blocked", blockedReason: "Няма връзка с машината." };
  await page.route("**/api/status", (r) => r.fulfill({ json: { ...status, nodes: [coolify] } }));
  await page.route("**/api/channels/alerts", (r) => r.fulfill({ json: { ...feed, items: [] } }));
  await page.evaluate(() => window.dispatchEvent(new Event("liveos:refresh")));
  const faults = page.getByRole("region", { name: /Проблеми от картата/ });
  await expect(faults.getByRole("link", { name: /Coolify/ })).toHaveAttribute("href", "/?node=coolify");
  await expect(faults.locator('[data-actions="node:coolify"]')).toHaveCount(1);
  await expect(faults.getByRole("heading")).toHaveText("Проблеми от картата · 1");
  await expect(page.getByText("Няма аларми.")).toHaveCount(0);
  await expect(page.getByRole("article")).toHaveCount(0);
});


test("Coolify with a partial security check is a warning, not a current alarm", async ({ page }) => {
  await login(page, "", "/channels/alerts");
  const status = await (await page.request.get("/api/status")).json() as StatusView;
  const coolify = status.nodes.find(n => n.id === "coolify")!;
  // A mocked snapshot with the old serverNow loses to a real poll (applyStatus keeps only the newest),
  // and a stale generatedAt hides the map problems. Answer every poll with a fresh snapshot instead.
  await page.route("**/api/status", route => {
    const at = new Date().toISOString();
    return route.fulfill({ json: { ...status, serverNow: at, source: { ...status.source, generatedAt: at },
      nodes: [{ ...coolify, state: "ok", issues: 1, advisory: "Непълна справка.", observedAt: at }] } });
  });
  const update = page.waitForResponse("**/api/status");
  await page.evaluate(() => window.dispatchEvent(new Event("liveos:refresh")));
  await update;
  await expect(page.getByRole("link", { name: "Coolify · С предупреждение" })).toHaveAttribute("href", "/?node=coolify");
  await expect(page.getByRole("link", { name: /Проблеми сега:/ })).toHaveCount(0);
  await expect(page.locator("[data-problems]")).toHaveAttribute("data-problems", "warning");
});
