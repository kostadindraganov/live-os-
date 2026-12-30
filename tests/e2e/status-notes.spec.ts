import { expect, test } from "@playwright/test";
import type { StatusView } from "@/lib/contract";
import { login } from "./helpers";

test("service and MCP are separate; the garage and the chat have disjoint lanes, even with a detail open", async ({ page }) => {
  await login(page);
  await page.evaluate(() => document.fonts.ready);
  await expect(page.locator('[data-node="archestra/mcp/coolify"]')).toHaveAccessibleName(/Coolify.*MCP.*Изправно/);
  const check = async (width: number) => {
    await page.setViewportSize({ width, height: 850 });
    const result = await page.evaluate(() => {
      const rect = (s: string) => document.querySelector(s)!.getBoundingClientRect();
      const garage = rect(".garage-pin");
      const launcher = rect("[data-chat-launcher]");
      // The scope label is sr-only (no .map-label) when a node has no scope, so the last caption is the status line.
      const captions = [...document.querySelectorAll<HTMLElement>('[data-node="omnigraph"] .map-label')];
      const caption = captions[captions.length - 1]!;
      return { clearAtAnyScroll: garage.right < launcher.left, painted: getComputedStyle(caption).backgroundColor !== "rgba(0, 0, 0, 0)",
        clipped: caption.scrollHeight > caption.clientHeight + 1, overflow: document.documentElement.scrollWidth > innerWidth };
    });
    expect(result, `${width}px`).toEqual({ clearAtAnyScroll: true, painted: true, clipped: false, overflow: false });
  };
  for (const width of [375, 768, 1024, 1440]) await check(width);
  const position = () => page.locator('[data-node="archestra"]').evaluate(el => {
    const rect = el.getBoundingClientRect();
    return [rect.x, rect.y + scrollY, rect.width];
  });
  const before = await position();
  await page.locator('[data-node="brain"]').click();
  await expect(page.getByTestId("node-panel").locator("[data-advisory]")).toContainText("Отговаря частично");
  expect(await position()).toEqual(before);
  for (const width of [1024, 1440]) await check(width);
  await page.keyboard.press("Escape");
  await page.getByRole("link", { name: "Пълни имена и обхват на MCP" }).click();
  await expect(page.getByRole("combobox", { name: "Филтър на системите" })).toHaveValue("mcp");
});

test("diagnostics and header agree; a prior recovery does not paint a currently stopped operator green", async ({ page }) => {
  await login(page, "", "/channels/diagnostics");
  await page.waitForLoadState("networkidle");
  const status = await (await page.request.get("/api/status")).json() as StatusView;
  const time = (hours: number) => new Date(Date.parse(status.serverNow) - hours * 3600_000).toISOString();
  const operator = status.nodes.find(n => n.id === "openmausbot")!;
  const brain = status.nodes.find(n => n.id === "brain")!;
  const nodes = [{ ...operator, state: "stopped", stoppedSince: time(2) }, brain, { ...operator, id: "other" }];
  const items = [{ channel: "diagnostics", id: "older", title: "Оправено тогава", source: "QA", level: "info", times: 1,
    nodeId: operator.id, transition: "recovered", occurredAt: time(7) }];
  await page.route("**/api/status", r => r.fulfill({ json: { ...status, nodes, links: [] } }));
  await page.route("**/api/channels/diagnostics", r => r.fulfill({ json: { mode: "mock", source: status.source, channel: "diagnostics", items } }));
  await page.evaluate(() => window.dispatchEvent(new Event("liveos:refresh")));
  await expect(page.locator("header [data-totals]")).toHaveCount(0);
  await expect(page.locator("main [data-totals]")).toContainText(/Изправни: 1.*Проблеми: 0.*Спрени: 1/);
  await expect(page.locator('[data-trouble="warnings"]')).toContainText("каталогът не се чете");
  await page.locator('[data-trouble="stopped"] summary').click();
  await expect(page.locator('[data-trouble="stopped"]')).toContainText(/Спряно от.*Последно възстановяване.*ново спиране/);
  await expect(page.locator('[data-look="past"]')).toContainText("Сега: Спряно");
});

test("Diagnostics puts two observed stops in the last 24 hours even when the message feed is old", async ({ page }) => {
  await login(page, "", "/channels/diagnostics");
  await page.waitForLoadState("networkidle");
  const status = await (await page.request.get("/api/status")).json() as StatusView;
  const at = (hours: number) => new Date(Date.parse(status.serverNow) - hours * 3_600_000).toISOString();
  const operator = status.nodes.find(n => n.id === "openmausbot")!;
  const nodes = [
    { ...operator, id: "nod", label: "Nod", state: "stopped", observedAt: status.serverNow, stoppedSince: at(6.5) },
    { ...operator, state: "stopped", observedAt: status.serverNow, stoppedSince: at(6) },
    { ...status.nodes.find(n => n.id === "brain")!, state: "blocked" },
  ];
  const items = [{ channel: "diagnostics", id: "old-fault", title: "По-стар проблем", source: "QA", level: "blocked", times: 1,
    nodeId: "brain", transition: "problem", occurredAt: at(25) }];
  await page.route("**/api/status", r => r.fulfill({ json: { ...status, nodes, links: [] } }));
  await page.route("**/api/channels/diagnostics", r => r.fulfill({ json: { mode: "mock", source: status.source, channel: "diagnostics", items } }));
  await page.evaluate(() => window.dispatchEvent(new Event("liveos:refresh")));

  const articles = page.getByRole("article");
  await expect(articles).toHaveCount(2);
  await expect(articles.nth(0)).toContainText(/OpenMausBot: отчетено спиране/i);
  await expect(articles.nth(0).locator("time")).toHaveAttribute("datetime", at(6));
  await expect(articles.nth(1)).toContainText("Nod: отчетено спиране");
  await expect(articles.nth(1).locator("time")).toHaveAttribute("datetime", at(6.5));
  await expect(page.getByText(/Няма .*промени.*24 часа/)).toHaveCount(0);
  const archive = page.locator("[data-old]");
  await expect(archive.locator("summary")).toContainText("По-стари от 24 часа 1");
  await archive.locator("summary").click();
  await expect(archive.getByRole("article")).toContainText("По-стар проблем");
});
