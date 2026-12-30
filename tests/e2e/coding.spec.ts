import AxeBuilder from "@axe-core/playwright";
import { type Page, expect, test } from "@playwright/test";
import { GarageRouting } from "../../collector/garage.mts";
import { groupProfiles, profile } from "../../collector/coding.mts";
import { SourceNode, type StatusView } from "@/lib/contract";
import { login } from "./helpers";

/** Use the collector's actual classification on a local fixture. Never change the shared sample or the live factory. */
async function factory(page: Page, width: number, running = false) {
  await page.setViewportSize({ width, height: width === 375 ? 812 : 900 });
  await page.clock.install();
  await login(page);
  await page.evaluate(() => document.fonts.ready);
  const initial = await (await page.request.get("/api/status")).json() as StatusView;
  let current = initial;
  await page.route("**/api/status", (r) => r.fulfill({ json: current }));
  let elapsed = 0;
  const poll = async (count: number) => {
    elapsed += 30_000;
    const at = new Date(Date.parse(initial.serverNow) + elapsed).toISOString();
    const { rows, links } = groupProfiles(Array.from({ length: count }, (_, i) => {
      const n = i + 1;
      const home = n === 46 || n === 47 ? "marshal" : n === 48 ? undefined : "codeden";
      const slug = `sf-worker-${n}`;
      return profile({ id: `client/${slug}`, label: `Екип ${n}`, kind: "client", state: "ok", lastUsedAt: n === 48 ? undefined : initial.serverNow },
        { slug, factory: home, factoryStatus: running ? "running" : undefined, codingType: i % 2 ? "Claude Code" : "Codex",
          lastSessionAt: n === 49 ? initial.serverNow : undefined, status: n === 50 ? "error" : n === 49 ? "busy" : n === 48 ? undefined : "idle" });
    }));
    const projection = new Map(rows.map((r) => [r.id, { ...r, observedAt: at }]));
    const routing = new GarageRouting();
    const guests = [{ id: 120, name: "CODE-FACTORY", state: "running" as const },
      { id: 121, name: "marshal", state: running ? "running" as const : "stopped" as const }];
    routing.project(new Map(projection), links, guests, new Map(), new Date(Date.parse(at) - 60_000).toISOString());
    routing.project(projection, links, guests, new Map(), at);
    current = { ...initial, serverNow: at, source: { ...initial.source, generatedAt: at },
      nodes: [...initial.nodes.map((n) => ({ ...n, active: false })), ...[...projection.values()].map((r) => SourceNode.parse(r))],
      links: [...new Set(links.map((l) => l.to))].map((to) => ({ from: "archestra", to, active: false })) };
    const done = page.waitForResponse("**/api/status");
    await page.clock.fastForward(30_000); // the real foreground interval, without a reload or a manual refresh
    await done;
  };
  await poll(50);
  await expect(page.locator('[data-node="factory/codeden"]')).toBeVisible();
  return poll;
}

const roster = (page: Page) => page.getByTestId("coding-panel");
const worker = (page: Page, n: number) => roster(page).locator(`[data-coding-agent="client/sf-worker-${n}"]`);
// Narrow 2D keeps the extra desktop MCPs mounted with display:none. Only drawn nodes have anchors.
const positions = (page: Page) => page.locator(".map-node:visible").evaluateAll((buttons) => buttons.map((button) => {
  const rect = button.getBoundingClientRect(), map = button.parentElement!.getBoundingClientRect();
  return [button.getAttribute("data-node"), rect.x + rect.width / 2 - map.x, rect.y - map.y];
}));

for (const width of [375, 768, 1440]) test(`${width}px: 50 workers, one parked house, two clicks to the fault and no motion on arrival`, async ({ page }) => {
  const poll = await factory(page, width);
  const scene = page.locator(".map");
  await expect(scene).toBeVisible();
  const house = scene.locator('[data-factory="codeden"]');
  await expect(scene.locator("[data-factory]")).toHaveCount(2);
  await expect(scene.locator('[data-factory="unassigned"]')).toContainText("1 общо · 0 работят");
  await expect(scene.locator('[data-node^="client/sf-"]')).toHaveCount(0);
  await expect(house).toContainText("1 от 47 с грешка");
  if (width === 1440) await expect(page.locator("[data-other-states]")).toContainText(/Възли: непотвърдени \d+/);
  await expect(house).toHaveAttribute("data-state", "blocked");
  await expect(page.getByText("Екип 50", { exact: true })).toHaveCount(0);
  if (width === 375) {
    await expect(scene.locator("#garage-open")).toHaveCount(1);
    await expect(page.locator(".over-map #garage-open")).toHaveCount(0);
  }
  const before = await positions(page);
  await page.screenshot({ path: `test-results/shots/coding-map-${width}.png`, fullPage: true });
  await house.click(); // 1
  await expect(roster(page).locator("[data-coding-agent]").first()).toContainText("Екип 50");
  await expect(roster(page).locator("[data-coding-agent]")).toHaveCount(47);
  await expect(worker(page, 50)).toBeInViewport({ ratio: 1 });
  await expect(roster(page).locator("[data-figure]:visible")).toHaveCount(width === 375 ? 0 : 12);
  await expect(roster(page).locator("[data-coding-agent]").nth(1)).toContainText("Екип 49");
  await expect(worker(page, 49)).toContainText("Работи сега");
  await expect(worker(page, 1)).toContainText("В покой");
  await expect(roster(page).getByRole("heading", { name: /Claude Code/ })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBe(0);
  await page.screenshot({ path: `test-results/shots/coding-list-${width}.png` });
  await worker(page, 50).click(); // 2
  await expect(page.locator("#node-title")).toHaveText("Екип 50");
  await expect(page.getByTestId("node-panel")).toContainText("Последна активност през Archestra");
  await expect(page.getByTestId("node-panel")).toContainText("kokimoto-SF · Claude Code");
  await page.keyboard.press("Escape");
  await expect(house).toBeFocused();
  await poll(50); // waiting for the next minute's collector cycle
  await poll(51);
  await expect(house).toContainText("1 от 48 с грешка");
  expect(await positions(page)).toEqual(before);
  console.info(`${width}px: 50 → 51, 1 building + 1 parked + 1 shared icon, 2 taps, 60 s simulated, ${before.length} unchanged anchors`);
  await page.locator("#coding-open").click();
  const field = roster(page).getByRole("searchbox");
  await field.fill("Екип 51");
  await expect(worker(page, 51)).toBeVisible();
  await expect(roster(page).locator("[data-coding-agent]")).toHaveCount(1);
  await field.fill("Кодери по машини");
  await expect(worker(page, 48)).toContainText("Непотвърден");
  await roster(page).getByRole("button", { name: "Затвори" }).click();
  await expect(page.locator("#coding-open")).toBeFocused();
  if (width === 375) {
    await expect(page.locator("#coding-open")).toBeInViewport({ ratio: 1 });
    await page.locator("#coding-open").click();
    await expect(worker(page, 50)).toBeInViewport({ ratio: 1 });
    await worker(page, 50).click();
    await expect(page.locator("#node-title")).toHaveText("Екип 50");
    await page.keyboard.press("Escape");
  }
  await page.locator("#garage-open").click();
  await expect(page.getByTestId("garage").getByRole("button", { name: /Kokimoto Factory.*Спряна.*Агенти: 2/ })).toHaveCount(1);
  await expect(page.getByTestId("garage")).not.toContainText("Екип");
});

test("two working factories in 2D: one shared coder station, focus filter, one building detail at a time", async ({ page }) => {
  await factory(page, 1440, true);
  await expect(page.locator("[data-node][data-factory]")).toHaveCount(3);
  await expect(page.locator('[data-node="factory/unassigned"]')).toHaveCount(1);
  const collisions = await page.locator("[data-node]").evaluateAll((nodes) => {
    const rects = nodes.map((n) => ({ box: n.getBoundingClientRect(), id: n.getAttribute("data-node") }));
    return rects.filter((r) => r.id?.startsWith("factory/")).flatMap(({ box: a, id }) => rects.filter(({ box: b, id: other }) =>
      other !== id && a.x < b.right && b.x < a.right && a.y < b.bottom && b.y < a.bottom).map((r) => r.id));
  });
  expect(collisions).toEqual([]);
  await page.locator("#coding-open").click();
  await expect(roster(page).locator("[data-coding-agent]")).toHaveCount(50);
  const faded = await page.locator('[data-node="brain"]').evaluate((el) => Number(getComputedStyle(el).opacity));
  expect(faded).toBeGreaterThan(0);
  expect(faded).toBeLessThan(1);
  await expect(page.locator('[data-factory="codeden"] .peg')).toHaveCount(12);
  const { violations } = await new AxeBuilder({ page }).analyze();
  expect(violations.map((v) => `${v.id}: ${v.nodes[0]?.html}`)).toEqual([]);
  await page.screenshot({ path: "test-results/shots/coding-filter-2d.png" });
  for (const home of ["codeden", "marshal"]) {
    await page.locator(`[data-node="factory/${home}"]`).click();
    await expect(roster(page).locator("[data-roster]")).toHaveCount(1);
    await expect(roster(page).locator("[data-roster]")).toHaveAttribute("data-roster", home);
    await expect(page.locator('[data-node][aria-pressed="true"]')).toHaveCount(1);
  }
  await page.keyboard.press("Escape");
  await expect(page.locator('[data-node="brain"]')).toHaveCSS("opacity", "1");
});

for (const width of [375, 768, 1440]) test(`${width}px: 50 standalone coders on 6 machines, one icon, two taps and a real Back`, async ({ page }) => {
  await page.setViewportSize({ width, height: width === 375 ? 812 : 900 });
  await page.clock.install();
  await login(page);
  const initial = await (await page.request.get("/api/status")).json() as StatusView;
  const at = new Date(Date.parse(initial.serverNow) + 30_000).toISOString();
  const { rows, links } = groupProfiles(Array.from({ length: 50 }, (_, i) => {
    const slug = `cli-${i}`;
    return profile({ id: `client/${slug}`, label: `Кодер ${i + 1}`, kind: "client", key: `ref-${i}`, toolsCount: i + 1, state: "ok", lastUsedAt: initial.serverNow },
      { slug, labels: { codingAgentId: slug, codingType: ["Claude Code", "Codex CLI", "Pi CLI", "OpenCode CLI"][i % 4], machine: `VM-${1 + i % 6}` },
        status: i === 49 ? "error" : "running", lastSessionAt: i < 7 ? initial.serverNow : undefined });
  }));
  const nodes = rows.map((r) => SourceNode.parse({ ...r, observedAt: at, ...(r.id === "client/cli-49" && {
    codingDay: { sessions: 3, toolCalls: 42, failedRequests: 2, totalTokens: 14852, billedCost: 0.75, subscriptionCost: 2.35 },
    codingAccess: { at: initial.serverNow, skills: ["Преглед на код"], mcp: ["GitHub", "Kaneo"] },
  }) }));
  expect(links).toHaveLength(50);
  await page.route("**/api/status", (r) => r.fulfill({ json: { ...initial, serverNow: at, source: { ...initial.source, generatedAt: at },
    nodes: [...initial.nodes, ...nodes], links: [...initial.links, { from: "archestra", to: "factory/unassigned", active: false }] } }));
  await page.clock.fastForward(30_000);
  const icon = page.locator('[data-node="factory/unassigned"]');
  await expect(icon).toHaveCount(1);
  await expect(icon).toContainText("Кодери по машини");
  await expect(icon).toContainText("50 общо · 7 работят");
  await expect(page.locator('[data-node^="client/cli-"]')).toHaveCount(0);
  await expect(page.locator(".map [data-factory]")).toHaveCount(1);
  await icon.scrollIntoViewIfNeeded();
  const sign = (await page.locator(".map-sign").boundingBox())!;
  const box = (await icon.boundingBox())!;
  expect(box.y + box.height).toBeLessThan(sign.y);
  await page.screenshot({ path: `test-results/shots/machines-${width}.png`, fullPage: true });
  await icon.click();
  const panel = roster(page);
  await expect(panel.locator("[data-machine]")).toHaveCount(6);
  const agents = panel.locator("[data-coding-agent]");
  await expect(agents).toHaveCount(50);
  expect(new Set(await agents.evaluateAll((all) => all.map((e) => e.getAttribute("data-coding-agent")))).size).toBe(50);
  await expect(agents.first()).toContainText("Кодер 50");
  await expect(agents.first()).toContainText("Codex CLI");
  await expect(agents.first()).toBeInViewport({ ratio: 1 });
  if (width === 375) {
    await expect(page.locator(".map")).toBeHidden();
    await expect(page.getByRole("navigation", { name: "Основна навигация" })).toBeHidden();
    expect((await panel.boundingBox())!.width).toBe(375);
    await expect(page.getByTestId("mock-notice")).toBeVisible();
  }
  await page.screenshot({ path: `test-results/shots/machines-panel-${width}.png` });
  await agents.first().click();
  await expect(page.locator("#node-title")).toHaveText("Кодер 50");
  const info = page.getByTestId("coding-facts");
  for (const item of ["Непотвърден произход", "VM-2", "14\u00a0852", "≈ по API цени", "2,35 USD", "Преглед на код", "GitHub, Kaneo", "Локално", "Не се чете"]) {
    await expect(info).toContainText(item);
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBe(0);
  await page.screenshot({ path: `test-results/shots/machines-detail-${width}.png`, fullPage: true });
  if (width === 375) {
    await page.getByTestId("node-panel").getByRole("button", { name: "Назад", exact: true }).click();
    await expect(agents).toHaveCount(50);
    await panel.getByRole("searchbox").fill("VM-6");
    await expect(agents).toHaveCount(8);
    await agents.first().click();
    await expect(info).toContainText("Не се чете");
    await expect(info).not.toContainText("0 USD");
    await page.getByTestId("node-panel").getByRole("button", { name: "Назад", exact: true }).click();
    await panel.getByRole("button", { name: "Назад", exact: true }).click();
    await expect(icon).toBeFocused();
  }
});
