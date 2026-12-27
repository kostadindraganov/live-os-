import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { login, openProfile } from "./helpers";
import { sfSnapshot } from "./sf-source";
import { isPillar } from "@/lib/pillars";
import type { Audit } from "@/lib/scores";

const site = "http://localhost:3127";
const source = "http://localhost:3197";

test("account opens on map checkboxes, choices survive a new session, hidden problems and factory agents stay reachable", async ({ page, request, browser }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  const now = new Date().toISOString();
  const row = (id: string, extra = {}) => ({ id, label: id, kind: "system", state: "ok", observedAt: now, ...extra });
  const nodes = [row("archestra"), row("nod", { state: "blocked" }), row("openmausbot", { state: "stopped" }),
    row("brain", { state: "stopped" }), row("trueforge", { state: "stopped", power: "stopped", garageId: "trueforge" }),
    row("client/qm", { kind: "client", label: "QM" }), row("factory/codeden", { factory: "codeden", label: "kokimoto-SF" }),
    row("factory/marshal", { factory: "marshal", label: "Kokimoto Factory" }),
    row("archestra/mcp/new", { kind: "mcp", parentId: "archestra", label: "Тестов MCP" }),
    row("factory/unassigned", { factory: "unassigned", label: "Кодери по машини" }),
    ...Array.from({ length: 50 }, (_, i) => row(`worker-${i}`, { kind: "agent", label: `Тест ${i}`,
      factory: i < 10 ? "codeden" : "unassigned", parentId: i < 10 ? "factory/codeden" : "factory/unassigned" }))];
  const links = ["trueforge", "client/qm", "nod", "factory/codeden"].map((to) => ({ from: "archestra", to }));
  await request.post(`${source}/documents`, { data: { "/status": { version: 1, generatedAt: now, nodes, links, removed: ["register"] } } });
  const url = `${site}/api/map-visibility`;
  expect((await request.post(url, { data: { nodeId: "nod", visible: false } })).status()).toBe(401);
  await login(page, site);
  expect((await page.request.post(url, { data: { nodeId: "nod", visible: false } })).status()).toBe(403);
  const refusals = await page.evaluate(async () => {
    const { csrfToken } = await (await fetch("/api/auth/session")).json();
    return Promise.all(["brain", "archestra", "proxmox", "missing"].map(async (nodeId) => (await fetch("/api/map-visibility", {
      method: "POST", headers: { "content-type": "application/json", "x-liveos-csrf": csrfToken }, body: JSON.stringify({ nodeId, visible: false }),
    })).status));
  });
  expect(refusals).toEqual([403, 403, 403, 403]);
  const building = (id: string) => page.locator(`[data-node="${id}"]`);
  for (const id of ["brain", "register", "nod"]) await expect(building(id)).toHaveAttribute("data-state", "blocked");
  await expect(building("openmausbot")).toHaveAttribute("data-state", "stopped");
  await expect(building("openmausbot").locator(".bld")).toHaveAttribute("data-active", "false");
  await expect(page.locator("#garage-open")).toHaveText(/1$/);
  await expect(building("vault")).toHaveCount(0);
  const settings = async () => {
    await openProfile(page);
    await expect(page.getByRole("button", { name: "Карта", exact: true })).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByTestId("map-settings")).toBeVisible();
  };
  const toggle = async (name: string) => {
    const button = page.getByTestId("map-settings").getByRole("checkbox", { name, exact: true });
    const prev = await button.isChecked();
    const response = page.waitForResponse(url);
    await button.click();
    expect((await response).status()).toBe(200);
    await expect(button).toBeChecked({ checked: !prev });
  };
  await settings();
  const menu = page.getByTestId("map-settings");
  const box = (name: string) => menu.getByRole("checkbox", { name, exact: true });
  const main = ["TrueForge", "QM", "OpenMausBot", "Nod", "Baalda", "Гараж", "9Router", "ops-scripts", "kokimoto-SF", "Кодери по машини", "Kokimoto Factory"];
  for (const name of main) {
    await expect(box(name)).toBeChecked();
    await expect(box(name)).toBeInViewport({ ratio: 1 }); // no submenu or scroll needed for the named items
  }
  await expect(menu.getByRole("checkbox", { name: /Brain|Archestra|Proxmox/ })).toHaveCount(0);
  await expect(menu).toContainText("Винаги видими");
  await expect(box("Сейф")).not.toBeChecked();
  await expect(box("Тестов MCP")).toBeChecked();
  await page.screenshot({ path: "test-results/shots/settings-open-375.png" });
  await page.setViewportSize({ width: 1440, height: 900 });
  for (const name of main) await expect(box(name)).toBeInViewport({ ratio: 1 });
  await page.locator("#profile-menu").screenshot({ path: "test-results/shots/settings-open-1440.png" });
  await page.setViewportSize({ width: 375, height: 812 });
  for (const [name, id] of [["Гараж", "garage"], ["Кодери по машини", "factory/unassigned"], ["9Router", "ninerouter"],
    ["Baalda", "baalda"], ["ops-scripts", "ops-scripts"], ["Kokimoto Factory", "factory/marshal"], ["Тестов MCP", "archestra/mcp/new"]] as const) {
    const icon = id === "garage" ? page.locator("#garage-open") : building(id);
    await toggle(name); await expect(icon).toHaveCount(0);
    if (name === "Тестов MCP") {
      await expect(page.locator("[data-mcp-excluded]")).toContainText("Тестов MCP · скрито от настройките");
    }
    await toggle(name); await expect(icon).toBeVisible();
  }
  const search = menu.getByRole("searchbox");
  await search.fill("zz-not-a-node");
  await expect(menu).toContainText("Намерени: 0");
  await expect(menu).not.toContainText("Скрити:");
  await search.fill("Тест 0");
  await expect(box("Тест 0")).toBeChecked();
  await toggle("Тест 0");
  await search.fill("");
  await expect(building("factory/codeden")).toContainText("9 агента");
  await toggle("Тест 0");
  await expect(building("factory/codeden")).toContainText("10 агента");
  for (const name of ["Nod", "OpenMausBot", "TrueForge", "kokimoto-SF", "QM"]) await toggle(name);
  await toggle("Сейф");
  await expect(page.getByTestId("map-settings")).toContainText("Скрити: 5");
  await menu.getByRole("button", { name: "Скрити: 5" }).click();
  await expect(menu.getByRole("checkbox")).toHaveCount(5);
  await expect(box("OpenMausBot")).not.toBeChecked();
  await menu.getByRole("button", { name: "Всички · скрити: 5" }).click();
  const audit = await new AxeBuilder({ page }).include("#profile-menu").analyze();
  expect(audit.violations.map((v) => v.id)).toEqual([]);
  await page.screenshot({ path: "test-results/shots/visibility-375.png" });
  await page.keyboard.press("Escape");
  await expect(building("vault")).toBeVisible();
  for (const id of ["nod", "openmausbot", "factory/codeden", "client/qm"]) await expect(building(id)).toHaveCount(0);
  await expect(page.locator(".map-layer-narrow [data-link]")).toHaveCount(0);
  await expect(page.locator("#garage-open")).toHaveText(/0$/);
  await expect(page.locator('[data-critical="3"]')).toHaveCount(1);
  await page.locator("#coding-open").click();
  await expect(page.locator("[data-coding-agent]")).toHaveCount(50);
  await page.getByRole("searchbox").fill("Тест 0");
  await expect(page.locator('[data-coding-agent="worker-0"]')).toBeVisible();
  await page.keyboard.press("Escape");
  await building("factory/unassigned").click();
  await expect(page.locator("[data-coding-agent]")).toHaveCount(40);
  await page.getByRole("searchbox").fill("Тест 0");
  await page.locator('[data-coding-agent="worker-0"]').click();
  await expect(page.getByTestId("coding-facts")).toContainText("Не се чете");
  const other = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  try {
    await login(other, site);
    await expect(other.locator('[data-node="nod"], [data-node="factory/codeden"]')).toHaveCount(0);
    await expect(other.locator("#garage-open")).toHaveText(/0$/);
  } finally { await other.close(); }
  await page.goto(`${site}/channels/alerts`);
  const hidden = page.getByRole("region", { name: "Проблеми в скрити системи" });
  await expect(hidden).toContainText("Nod · Скрита от картата");
  await hidden.getByRole("button", { name: "Покажи" }).click();
  await expect(hidden).toHaveCount(0);
  await page.goto(site);
  await expect(building("nod")).toHaveAttribute("data-state", "blocked");
  await settings();
  await toggle("TrueForge");
  await expect(page.locator("#garage-open")).toHaveText(/1$/);
  await page.getByRole("button", { name: "Върни по подразбиране" }).click();
  await expect(page.getByTestId("map-settings")).toContainText("Скрити: 1");
  await page.keyboard.press("Escape");
  await expect(building("factory/codeden")).toBeVisible();
  await expect(building("vault")).toHaveCount(0);

  // A new collector document must change the still-open list using the real server projection, not a client fixture.
  await settings();
  const added = row("client/build-bot", { kind: "bot", label: "Build Bot" });
  const updated = { version: 1, generatedAt: new Date().toISOString(), nodes: [...nodes, added], links: [...links, { from: "archestra", to: added.id }] };
  await request.post(`${source}/documents`, { data: { "/status": updated } });
  await expect(async () => {
    await page.getByRole("button", { name: /Обнови сега/ }).click();
    await expect(box("Build Bot")).toBeChecked({ timeout: 1000 });
  }).toPass({ timeout: 8000 });
  await expect(menu.locator('[data-map-setting="client/build-bot"]')).toContainText("Нов");
  await expect(building(added.id)).toBeVisible();
  await toggle(added.label); await expect(building(added.id)).toHaveCount(0);
  await toggle(added.label); await expect(building(added.id)).toBeVisible();
  await search.fill(added.label);
  await page.screenshot({ path: "test-results/shots/settings-new-375.png" });
});

test("HTTP collector to UI: adjacent factories, sf-claude inventory without recent work, no cross-client burn", async ({ page, request }) => {
  await login(page, site);
  const previous = await (await page.request.get(`${site}/api/status`)).json() as { nodes: { id: string }[] };
  const snapshot = await sfSnapshot();
  expect(JSON.stringify(snapshot)).not.toContain("LEAK-CANARY");
  const removed = previous.nodes.map((n) => n.id).filter((id) => !isPillar(id) && !snapshot.nodes.some((n) => n.id === id));
  await request.post(`${source}/documents`, { data: { "/status": { ...snapshot, removed } } });
  await expect.poll(async () => (await (await page.request.get(`${site}/api/status?fresh`)).json()).source.generatedAt,
    { timeout: 8000 }).toBe(snapshot.generatedAt);
  await page.reload();
  const house = page.locator('[data-node="factory/codeden"]');
  await expect(house.getByText("5 агента", { exact: true })).toBeVisible();
  await expect(page.locator('[data-node="factory/unassigned"]').getByText("1 общо", { exact: true })).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  for (const width of [320, 375, 768, 1024, 1440]) {
    await page.setViewportSize({ width, height: width < 600 ? 812 : 900 });
    await house.evaluate((n) => n.scrollIntoView({ block: "center" }));
    const result = await page.locator(".map").evaluate((map) => {
      const boxes = [...map.querySelectorAll<HTMLElement>(".map-node, #garage-open, .map-sign")].filter((n) => n.checkVisibility()).map((n) => {
        // Include the SVG above its negative margin, the badge, both captions and the entire hit target.
        const rects = [n, ...n.querySelectorAll(".bld,.map-badge,:scope > span")].map((s) => s.getBoundingClientRect());
        return { id: n.dataset.node ?? n.id, top: Math.min(...rects.map((r) => r.top)), bottom: Math.max(...rects.map((r) => r.bottom)),
          left: Math.min(...rects.map((r) => r.left)), right: Math.max(...rects.map((r) => r.right)), y: rects[0]!.top };
      });
      const row = boxes.filter((r) => r.id.startsWith("factory/")).sort((a, b) => a.left - b.left);
      const overlaps = row.flatMap((a) => boxes.filter((b) => a !== b && a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top).map((b) => b.id));
      const region = map.getBoundingClientRect();
      const y = Math.floor(Math.min(...row.map((r) => r.top))) - 12;
      return { order: row.map((r) => r.id), ySpread: Math.max(...row.map((r) => r.y)) - Math.min(...row.map((r) => r.y)), overlaps,
        clipped: [...map.querySelectorAll<HTMLElement>("[data-factory] .map-label")].filter((e) => e.scrollHeight > e.clientHeight + 1).map((e) => e.innerText),
        clip: { x: region.x, width: region.width, y, height: Math.ceil(Math.max(...row.map((r) => r.bottom))) - y + 12 } };
    });
    expect(result.order).toEqual(["factory/codeden", "factory/unassigned", "factory/marshal"]);
    expect(result.ySpread).toBeLessThan(1);
    expect(result.overlaps, `${width}px`).toEqual([]);
    expect(result.clipped, `${width}px`).toEqual([]);
    await page.screenshot({ path: `test-results/shots/factories-row-${width}.png`, clip: result.clip });
    console.info(`${width}px: three stations, ${result.ySpread}px vertical difference, no overlap`);
  }
  await page.setViewportSize({ width: 375, height: 812 });
  await house.click();
  await expect(page.locator("[data-coding-agent]")).toHaveCount(5);
  await page.locator('[data-coding-agent="client/sf-claude"]').click();
  const panel = page.getByTestId("node-panel");
  const facts = page.getByTestId("coding-facts");
  const inventory = page.getByTestId("gateway-inventory");
  await expect(panel).toContainText("Неизвестно");
  await expect(panel).not.toContainText("Работи сега");
  for (const label of ["sf-claude", "Claude Code", "CODE-FACTORY", "Инструменти31", "Зададени скилове2"]) await expect(inventory).toContainText(label);
  await expect(inventory).not.toContainText("Не се чете");
  for (const fact of ["Преглед на код, Тестове", "GitHub, Kaneo", "преди 2 мин", "преди 8 мин", "Видими MCP извиквания2", "Потвърдени MCP грешки1", "не връща отделен отчет"]) await expect(facts).toContainText(fact);
  await expect(facts).not.toContainText("USD");
  await expect(facts).not.toContainText("9000");
  await expect(inventory).toBeInViewport({ ratio: 1 });
  await expect(page.getByTestId("agent-log")).toBeVisible();
  await page.screenshot({ path: "test-results/shots/sf-claude-375.png" });
  await page.screenshot({ path: "test-results/shots/sf-claude-full-375.png", fullPage: true });
  const audit = await new AxeBuilder({ page }).include('[data-testid="node-panel"]').analyze();
  expect(audit.violations.map((v) => v.id)).toEqual([]);
  await panel.getByRole("button", { name: "Назад", exact: true }).click();
  await page.locator("[data-coding-agent]").filter({ hasText: "Codex A" }).click();
  for (const fact of ["sf-codex", "Инструменти60", "Инструменти в профила4", "Токени310", "1 USD", "0,23 USD"]) await expect(facts).toContainText(fact);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBe(0);
  await page.screenshot({ path: "test-results/shots/sf-codex-full-375.png", fullPage: true });
});

test("checked but disconnected: LXC 118 stays next to the coding icon, zero outside is scoped, two conflicting counts stay visible", async ({ page, request }) => {
  await login(page, site);
  const old = await (await page.request.get(`${site}/api/status`)).json() as { nodes: { id: string }[] };
  const snapshot = await sfSnapshot(true);
  const removed = old.nodes.map((n) => n.id).filter((id) => !isPillar(id) && !snapshot.nodes.some((n) => n.id === id));
  await request.post(`${source}/documents`, { data: { "/status": { ...snapshot, removed } } });
  await expect.poll(async () => (await (await page.request.get(`${site}/api/status?fresh`)).json()).source.generatedAt,
    { timeout: 8000 }).toBe(snapshot.generatedAt);
  await page.reload();
  const factory = page.locator('[data-node="factory/marshal"]');
  for (const width of [1440, 375]) {
    await page.setViewportSize({ width, height: 812 });
    await expect(factory).toHaveAttribute("data-state", "stopped");
    await expect(factory).toContainText("Спряна");
    await expect(factory.locator(".bld")).toHaveAttribute("data-active", "false");
    await factory.evaluate((e) => e.scrollIntoView({ block: "center" }));
    const row = await page.locator(".map [data-factory]").evaluateAll((all) => all.map((e) => ({
      id: e.getAttribute("data-factory"), y: e.getBoundingClientRect().top, x: e.getBoundingClientRect().left })).sort((a, b) => a.x - b.x));
    expect(row.map((n) => n.id)).toEqual(["codeden", "unassigned", "marshal"]);
    expect(new Set(row.map((n) => n.y)).size).toBe(1);
    await page.screenshot({ path: `test-results/shots/factory-off-${width}.png` });
  }
  await factory.click();
  await expect(page.getByTestId("coding-panel")).toContainText("LXC 118");
  await page.keyboard.press("Escape");
  await page.locator('[data-node="factory/unassigned"]').click();
  await expect(page.locator('[data-node="factory/unassigned"]')).not.toContainText("0 общо");
  await expect(page.locator("[data-coder-totals]")).toContainText("Общо кодери: 5");
  await expect(page.getByTestId("coding-panel")).toContainText("Във фабриките: 5 · Извън тях: 0");
  await expect(page.getByTestId("coding-panel").getByRole("searchbox")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Всички кодиращи агенти" })).toBeVisible();
  await page.screenshot({ path: "test-results/shots/coding-totals-375.png" });
  await page.keyboard.press("Escape");
  await page.locator('[data-node="client/qm"]').click();
  await expect(page.getByTestId("node-panel")).toContainText("Proxmox не потвърждава");
  await expect(page.getByTestId("node-panel")).toContainText("точно съвпадащо име");
  await expect(page.getByTestId("node-panel")).toContainText("модела QM в 9Router");
  await page.keyboard.press("Escape");
  await page.locator('[data-node="factory/codeden"]').click();
  await page.locator('[data-coding-agent="client/sf-claude"]').click();
  await expect(page.getByTestId("gateway-inventory")).toContainText("списък0");
  await expect(page.getByTestId("gateway-inventory")).toContainText("детайл31");
  await page.screenshot({ path: "test-results/shots/factory-counts-375.png" });
});

test("legacy panel URLs resolve to the existing service", async ({ page }) => {
  await login(page);
  for (const [alias, label] of [["router", "9Router"], ["duckdb", "База DuckDB / Corpus"], ["safe", "Сейф"]]) {
    await page.goto(`/?node=${alias}`);
    await expect(page.locator("#node-title")).toHaveText(label!);
  }
});

test("27 catalogue rows: parked profiles last, real weekly subset, and separately aged balance and score", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await login(page);
  const data = await (await page.request.get("/api/status")).json();
  const at = data.serverNow;
  const ago = new Date(Date.parse(at) - 45 * 3600_000).toISOString();
  const people = Array.from({ length: 27 }, (_, i) => ({ id: `archestra/agent/qa-${i}`, parentId: "archestra", kind: "agent", label: i < 5 ? `[ARCHIVED] A${i}` : `Агент ${i}`,
    observedAt: at, state: i < 5 ? "stopped" : "ok", active: false, issues: 0 }));
  const weekly = { table: "agent_reports", asOf: at, complete: true, agents: [{ nodeId: people[12]!.id, tasks: 2, runs: 2, done: 2, failed: 0, blocked: 0, running: 0, tokens: 15, costUsd: null }] };
  const supplies = { rows: [{ kind: "credits", label: "Баланс QA", id: "credits/qa", checkedAt: ago, left: 19, source: "QA" }], file: "ok", rejected: 0 };
  const audit: Audit = { auditedAt: ago, scores: { system: { score: 8 } }, agents: [], staleAfterHours: 96, cadenceVerified: true, partial: true };
  await page.route("**/api/status*", (r) => r.fulfill({ json: { ...data, weekly, supplies, audit,
    nodes: [...data.nodes.filter((n: { kind: string }) => n.kind !== "agent"), ...people] } }));
  await openProfile(page); await page.getByRole("button", { name: /Обнови сега/ }).click(); await page.keyboard.press("Escape");
  await expect(page.getByTestId("score-strip")).toContainText("преди 45 часа");
  await page.locator('[data-node="archestra"]').click();
  const roster = page.getByTestId("agents");
  await expect(roster).toContainText("5 от 27");
  await expect(roster).not.toContainText("ARCHIVED");
  await roster.getByLabel(/Работа за 7 дни/).check();
  await expect(roster.locator("[data-agent]")).toHaveCount(1);
  await expect(roster).toContainText("Агент 12");
  await roster.getByLabel(/Работа за 7 дни/).uncheck();
  await roster.getByLabel("Търси по име или роля").fill("[ARCHIVED]");
  await expect(roster.locator("[data-agent]").first()).toContainText("Спряно");
  await roster.locator("[data-agent]").first().click();
  await expect(page.getByTestId("node-panel")).toContainText("Спряно");
  await page.keyboard.press("Escape");
  await page.locator("#supplies-open").click();
  const balance = page.locator('[data-supply="credits/qa"] summary');
  await expect(balance).toContainText("Последно известно 19");
  await expect(balance).toContainText("Стара проверка · преди 45 часа");
  await expect(balance).not.toContainText("Остават");
});
