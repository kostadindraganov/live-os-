import AxeBuilder from "@axe-core/playwright";
import { test, expect } from "@playwright/test";
import { login, openProfile } from "./helpers";

const site = "http://localhost:3108";
const endpoint = "http://localhost:3194/documents";

const auditAt = new Date(Math.floor(Date.now() / 86400000) * 86400000 - 36 * 3600000).toISOString();

test.beforeAll(async ({ browser, request }) => {
  const page = await browser.newPage();
  expect((await request.get(`${site}/api/briefing`)).status()).toBe(401);
  const t = new Date().toISOString();
  const node = { id: "archestra", state: "blocked", blockedReason: "Няма връзка с ядрото.", observedAt: t };
  const roles = ["DevOps", "Research", "QA", "Developer", "Security", "Designer", "Support", "Data", "Marketing", "Network", "Archive"];
  const task = { id: "456", title: "Преглед на отчета" };
  await request.post(endpoint, { data: {
    "/status": { version: 1, generatedAt: t, audit: {
      version: 1, source: "audit-agent", table: "evolution_scores", auditedAt: auditAt, entries: [
        { subject: "system", score: 8.25, basis: "Проверени системи", factors: [{ label: "Инфраструктура", score: 8 }] },
        { subject: "brain", score: 0, basis: "Възстановяване", scriptScore: 7, ceiling: 8.43,
          factors: [{ label: "Копия", score: 4.2 }, { label: "Проверки", score: 6.1 }, { label: "Покритие", score: 7 }, { label: "Давност", score: 8.43 }] },
        { subject: "agents", score: 7.9, basis: "Качество на задачите" },
        { subject: "jarvis", score: 8.7, basis: "Завършени задачи" },
        ...Array.from({ length: 51 }, (_, i) => ({ subject: "agent", nodeId: `agent-${i}`, score: i === 50 ? 10 : i % 10 })),
      ],
    }, nodes: [node,
      ...Array.from({ length: 10 }, (_, i) => ({ ...node, id: `tool-${i}`, parentId: "archestra", kind: "mcp", label: `Инструмент ${i}`, blockedBy: "archestra" })),
      ...Array.from({ length: 51 }, (_, i) => ({ id: `agent-${i}`, parentId: "archestra", kind: "agent", observedAt: t,
        label: `Агент ${i}`, state: "ok", role: i === 50 ? "Архитект" : roles[i % roles.length],
        ...(i === 50 ? { about: "Преглежда решенията", modelName: "Workers combo", toolsCount: 2, toolNames: ["reports__get", "tasks__read"], stats: [{ label: "Сесии за 24 часа", value: "3" }, { label: "Грешки на модела за 24 часа", value: "1" }], lastUsedAt: new Date(Date.now() - 420000).toISOString() } : {}),
      })),
      { ...node, id: "agent-lab", parentId: "archestra", kind: "agent", label: "Проверител", state: "blocked" }] },
    "/approvals": { version: 1, generatedAt: t, requests: [
      { id: "notify-review-123", agent: "Проверител", tool: "demo__read", access: "read", reason: "Преглед", task, requestedAt: t }] },
  } });
  await login(page, site, "/systems");
  await page.close(); // the next entrance cannot rely on browser storage
  const stamp = new Date().toISOString();
  const ago = (h: number) => new Date(Date.now() - h * 3600000).toISOString();
  const common = { source: "Събирач", occurredAt: stamp, channel: "diagnostics", nodeId: "brain" };
  await request.post(endpoint, { data: { "/feed": {
    version: 1, generatedAt: stamp, items: [
      { ...common, id: "notify/review-123", title: "История на заявката", channel: "alerts", level: "attention" },
      { ...common, id: "change/1", title: "Неуспешна проверка", level: "attention", transition: "problem" },
      { ...common, id: "change/2", title: "Проверката мина", level: "info", transition: "recovered" },
      { ...common, id: "old", title: "Не е от този период", occurredAt: new Date(Date.now() - 86400000).toISOString(), transition: "recovered" },
    ], work: { origin: "board", generatedAt: stamp, tasks: [
      { ...task, status: "done", completedAt: stamp },
      { id: "812", title: "Провери опашката", owner: "DevOps", status: "in_progress", lastActivityAt: ago(3) },
      { id: "813", title: "Провери архива", owner: "Agent B", waitingFor: "Agent A", status: "waiting", lastActivityAt: ago(26) },
      { id: "814", title: "Не е заседнала", status: "waiting", lastActivityAt: ago(4) },
    ] },
  } } });
});

test("two visits: real changes, pending and blocked now; sidebar focus and a read-only refresh", async ({ page }) => {
  await login(page, site);
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible(); await page.keyboard.press("Escape");
  const button = page.locator("#brief-open");
  await expect(button).toContainText("Нови проблеми: поне 1"); // The feed was sampled before the second visit.
  await button.click();
  await expect(button).toHaveAttribute("aria-expanded", "true");
  const sidebar = page.getByTestId("briefing");
  await expect(sidebar).toContainText("Справка към");
  await expect(sidebar.locator("[data-brief-diagnosis]")).toContainText("Проблеми: 2");
  await expect(sidebar).toContainText("края на периода");
  await expect(sidebar.getByRole("button", { name: /Archestra/ })).toHaveCount(1);
  await expect(page.locator("#brief-title")).toBeFocused();
  for (const text of ["Нови проблеми", "Оправени проблеми", "Чакат одобрение сега", "Завършени задачи", "Блокирани агенти сега"]) {
    await expect(sidebar.getByRole("heading", { name: new RegExp(text) })).toBeVisible();
  }
  await expect(sidebar).not.toContainText("Не е от този период");
  await page.keyboard.press("Escape");await expect(button).toBeFocused();
  await page.locator('[data-node="archestra"]').click();
  await expect(page.locator("#node-title")).toHaveText("Archestra");
  await expect(button).toHaveAttribute("aria-expanded", "false");
  await page.keyboard.press("Escape");
  const read = async () => (await page.request.get(`${site}/api/briefing`)).json();
  const first = await read();
  expect((await page.request.post(`${site}/api/briefing`)).status()).toBe(403);
  expect((await read()).since).toBe(first.since);
  expect((await read()).opened).toBe(first.opened);
  expect(first.since).toBeLessThan(first.opened);
  expect(JSON.stringify(first)).not.toContain("digest");
  expect((await (await page.request.get(`${site}/api/approvals`)).json()).items[0].status).toBe("pending");
});

test("a missing source is not a quiet factory", async ({ page }) => {
  await login(page, "http://localhost:3103");
  const brief = page.getByTestId("briefing");
  const report = await (await page.request.get("http://localhost:3103/api/briefing")).json();
  await page.route("**/api/briefing", (r) => r.fulfill({ json: { ...report, lead: "Непълни данни", since: report.at - 3600000 } }));
  await page.evaluate(() => window.dispatchEvent(new Event("liveos:refresh")));
  await expect(page.locator("#brief-open")).toContainText("Непълни данни");
  await page.locator("#brief-open").click();
  await expect(brief.getByText(/^Непълни данни\.?$/)).toHaveCount(1);
  await expect(brief.getByRole("link", { name: "Провери източниците" })).toHaveAttribute("href", "/channels/diagnostics");
  await page.evaluate(() => scrollTo(0, 480));
  await expect(brief.getByRole("button", { name: "Затвори" })).toBeInViewport();
  await expect(page.getByTestId("briefing")).toContainText("Бордът не се чете.");
  await expect(page.getByTestId("briefing")).not.toContainText("Нищо ново");
  await expect(page.getByTestId("briefing").getByText("Непълни данни", { exact: true })).toHaveCount(0);
});

test("planted: two stalled tasks, current work excluded, Explain is an unsent support draft", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await login(page, site);
  await expect(page.getByRole("dialog")).toBeVisible(); await page.keyboard.press("Escape");
  const box = page.getByTestId("stalled");
  await box.locator("summary").click();
  await expect(box.locator("[data-stalled]")).toHaveCount(2);
  await expect(box).not.toContainText("Не е заседнала");
  const first = box.locator('[data-stalled="813"]');
  await expect(first).toContainText("Agent B чака Agent A");
  await expect(first).toContainText("преди 26 часа");
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBe(0);
  // Only the kind and the number leave the browser. What is known about the task is added by the server.
  let asked: unknown;
  await page.route("**/api/chat", (r) => { asked = r.request().postDataJSON(); return r.fulfill({ status: 503, json: {} }); });
  await first.getByRole("button", { name: "Обясни" }).click();
  await expect.poll(() => asked).toMatchObject({ explain: true, text: "", problem: { kind: "task", id: "813" } });
  expect(JSON.stringify(asked)).not.toContain("Провери архива");
});

test("planted cascade: one cause, ten consequences and an independent blocked agent", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await login(page, site);
  await expect(page.getByRole("dialog")).toBeVisible(); await page.keyboard.press("Escape");
  await expect(page.locator('[data-critical="2"]')).toBeVisible();
  await expect(page.locator('[data-node="archestra"]')).toHaveAttribute("data-state", "blocked");
  await expect(page.locator('[data-root="archestra"][data-state="affected"]:visible')).toHaveCount(10);
  await page.locator('[data-node="tool-1"]').click();
  await expect(page.getByTestId("node-panel")).toContainText("Следствие");
  await page.getByRole("button", { name: "Причина: Archestra" }).click();
  await expect(page.locator("#node-title")).toHaveText("Archestra");
  await expect(page.locator('[data-cascade="archestra"] button')).toHaveCount(10);
  await page.keyboard.press("Escape");
  await expect(page.locator('.map-node[data-state="affected"]:visible')).toHaveCount(10);
});

test("garage: ten stopped, details, actual restart and deletion on the map", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await login(page, site);
  await expect(page.getByRole("dialog")).toBeVisible(); await page.keyboard.press("Escape");
  const base = await (await page.request.get(`${site}/api/status`)).json();
  const stored = new Date(Date.now() - 4 * 3600000).toISOString();
  const units = Array.from({ length: 10 }, (_, i) => ({ id: `park-${i}`, garageId: `park-${i}`, power: "stopped", label: `Машина ${i}`, kind: "mcp", parentId: "archestra", state: "stopped", active: false, issues: 0, observedAt: base.serverNow, stoppedSince: stored }));
  let extra = units;
  await page.route("**/api/status*", (r) => r.fulfill({ json: { ...base, nodes: [...base.nodes, ...extra] } }));
  const refresh = async () => {
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  };
  await page.clock.install();
  await page.clock.fastForward(65000);await refresh();
  const garage = page.locator("#garage-open");
  await expect(garage).toHaveAccessibleName(/^Гараж\s*, спрени: 10$/);
  await expect(page.locator(".map #garage-open")).toHaveCount(1);
  const button = (await garage.boundingBox())!;
  const router = (await page.locator('[data-node="ninerouter"]').boundingBox())!;
  expect(Math.min(button.height, button.width)).toBeGreaterThanOrEqual(44);
  expect(button.x + button.width).toBeLessThan(router.x);
  expect(Math.abs(button.y - router.y)).toBeLessThan(60);
  await page.locator(".map").screenshot({ path: "test-results/shots/garage-375.png" });
  await expect(page.locator('[data-node^="park-"]')).toHaveCount(0);
  await garage.click();
  await expect(page.getByTestId("garage").getByRole("heading")).toHaveText("Гараж 10");
  await expect(page.getByTestId("garage").locator("li")).toHaveCount(10);
  await page.getByTestId("garage").getByRole("button", { name: /Машина 0.*от/ }).click();
  await expect(page.locator("#node-title")).toHaveText("Машина 0");
  await page.keyboard.press("Escape");await expect(garage).toBeFocused();
  await expect(page.locator(".map")).toBeVisible();
  await expect(page.locator('[data-node^="park-"]')).toHaveCount(0);
  extra = [{ ...units[0]!, state: "ok", garageId: "", power: "running" }, ...units.slice(2)];
  await page.clock.fastForward(65000);await refresh();
  await expect(garage).toContainText("8");
  await page.getByRole("button", { name: /Покажи всички .* MCP/ }).click();
  await expect(page.locator('[data-node="park-0"]:visible')).toHaveAttribute("data-state", "ok");
  await expect(page.locator('[data-node="park-1"]')).toHaveCount(0);
});

test("one real click and the same request from chat create exactly one fixture ticket", async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await login(page, site);await expect(page.getByRole("dialog")).toBeVisible();await page.keyboard.press("Escape");
  expect((await request.get(`${site}/api/repairs?kind=node&id=archestra`)).status()).toBe(401);
  expect((await page.request.post(`${site}/api/repairs`, { data: { kind: "node", id: "archestra" } })).status()).toBe(403);
  await page.locator('[data-node="archestra"]').click();
  const panel = page.getByTestId("node-panel");
  await panel.getByRole("button", { name: "Оправи", exact: true }).click();
  await expect(panel.getByRole("link", { name: /Задача създадена/ })).toHaveAttribute("href", "https://board.invalid/tasks/8123");
  let remote = 0;
  page.on("request", (r) => { if (new URL(r.url()).pathname === "/api/chat") remote++; });
  await page.locator("button[aria-expanded]").filter({ hasText: /чат/i }).last().click();
  const input = page.locator("#chat-input");await input.fill("оправи го");await input.press("Enter");
  await expect(page.locator("[data-chat-panel]")).toContainText("8123");
  expect((await (await request.get("http://localhost:3194/post-count")).json()).posts).toBe(1);
  expect(remote).toBe(0);
});

for (const width of [375, 768, 1440]) test(`Archestra visible roster: ${width}px, 52 agents, more, filter and inspect`, async ({ page }) => {
  await page.setViewportSize({ width, height: width === 375 ? 812 : 960 });
  await login(page, site);await expect(page.getByRole("dialog")).toBeVisible();await page.keyboard.press("Escape");
  await page.locator('[data-node="archestra"]').click();
  const roster = page.getByTestId("agents");
  const entries = roster.locator("[data-agent]");
  await expect(entries).toHaveCount(5);
  await expect(roster.getByText("5 от 52")).toBeVisible();
  expect(await roster.evaluate((e) => e.closest("details") === null)).toBe(true);
  await expect(entries.first()).toContainText("Проверител");
  expect(await entries.evaluateAll((rows) => rows.every((r) => r.getBoundingClientRect().height >= 44 && r.querySelector("svg")))).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBe(0);
  await page.screenshot({ path: `test-results/shots/agents-${width}.png` });
  await roster.getByRole("button", { name: "Покажи още 47" }).click();
  await expect(entries).toHaveCount(52); await expect(entries.nth(5)).toBeFocused();
  const field = roster.getByRole("textbox");await field.fill("несъществуващ");
  await expect(roster).toContainText("Няма съвпадения");await field.fill("архитект");
  await expect(entries).toHaveCount(1);await entries.first().press("Enter");
  const details = page.getByTestId("node-panel");
  await expect(page.locator("#node-title")).toHaveText("Агент 50");
  for (const label of ["Преглежда решенията", "Workers combo", "Изправно", "Последна активност", "Сесии за 24 часа", "Оценка от одита"]) await expect(details).toContainText(label);
  await expect(details.locator("dt", { hasText: "Инструменти" }).locator("+ dd")).toHaveText("2");
  await expect(details).not.toContainText(/tasks__read|reports__get|Достъпни инструменти|скрито/);
  await details.locator("dt", { hasText: "Инструменти" }).scrollIntoViewIfNeeded();
  await page.screenshot({ path: `test-results/shots/agent-count-${width}.png` });
  await expect(details.getByTestId("agent-log")).toBeVisible();
  await details.getByRole("button", { name: "Към Archestra" }).click();
  await expect(roster).toBeVisible(); await roster.locator('[data-agent="agent-0"]').click();
  await expect(details).toContainText("Няма запис");
  await expect(details).not.toContainText("Имената на инструментите");
  await expect(details).toContainText("Не се чете");
});

for (const [width, height] of [[320, 680], [375, 812], [768, 1024], [1440, 900]] as const) test(`audit dials at ${width}: dated details, every agent, settings, map and chat`, async ({ page }) => {
  await page.setViewportSize({ width, height });
  await login(page, site);await expect(page.getByRole("dialog")).toBeVisible();await page.keyboard.press("Escape");
  const strip = page.getByTestId("score-strip");
  await expect(strip.locator("button")).toHaveCount(4);
  const alignment = await strip.evaluate((root) => {
    const buttons = [...root.querySelectorAll("button")];
    const heading = document.querySelector("[data-testid=verdict]")!.getBoundingClientRect();
    const strip = root.getBoundingClientRect();
    const map = document.querySelector(".map-stage")!.getBoundingClientRect();
    return { rows: new Set(buttons.map((b) => Math.round(b.getBoundingClientRect().top))).size,
      within: root.scrollWidth <= root.clientWidth, inFlow: heading.bottom <= strip.top && strip.bottom <= map.top };
  });
  expect(alignment).toEqual({ rows: 1, within: true, inFlow: true });
  await expect(strip.locator("time")).toHaveAttribute("datetime", auditAt);
  await expect(strip.locator('[data-score="brain"]')).toContainText("0");
  await expect(strip.locator('[data-score="jarvis"]')).toContainText("8,7");
  expect(await strip.locator(".score-dial").evaluateAll((all) => all.map((e) => (e as HTMLElement).dataset.tone))).toEqual(["high", "low", "mid", "high"]);
  await expect(page.locator("[data-map-switch]")).toHaveCount(0);
  await page.evaluate(() => document.fonts.ready);
  const geometry = async () => page.evaluate(() => {
    const selectors = ["[data-score]", "#garage-open", "#coding-open", "[data-chat-launcher]"];
    const controls = [...document.querySelectorAll<HTMLButtonElement>(selectors.join(","))];
    if (!document.querySelector("[data-chat-launcher]")) throw new Error("No support launcher");
    const rects = controls.map((e) => e.getBoundingClientRect());
    return { overflow: document.documentElement.scrollWidth - innerWidth,
      small: rects.some((r) => r.width < 44 || r.height < 44),
      overlap: rects.some((a, i) => rects.slice(i + 1).some((b) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top)),
      covered: controls.filter((e, i) => { const r = rects[i]!; const y = r.y + r.height / 2;
        return y > 0 && y < innerHeight - 60 && !e.contains(document.elementFromPoint(r.x + r.width / 2, y)); }).map((e) => e.id) };
  });
  await page.screenshot({ path: `test-results/shots/score-${width}.png` });
  expect(await geometry()).toEqual({ overflow: 0, small: false, overlap: false, covered: [] });
  const panel = page.getByTestId("score-panel");
  for (const [id, text] of [["system", "Инфраструктура"], ["brain", "Възстановяване"], ["jarvis", "Завършени задачи"]] as const) {
    const b = strip.locator(`[data-score="${id}"]`);await b.click();
    await expect(page.locator("#score-title")).toBeFocused();await expect(panel).toContainText(text);
    await expect(panel).toContainText("Audit Agent");
    await page.keyboard.press("Escape");await expect(b).toBeFocused();
  }
  await strip.locator('[data-score="agents"]').press("Enter");
  const list = page.getByTestId("score-agents");
  await expect(list.locator("li")).toHaveCount(28);
  await list.getByRole("button", { name: "Следваща страница" }).click();
  await expect(list.locator("li")).toHaveCount(27);
  await expect(list).toContainText("26–49 от 49");
  await expect(list).toContainText("Със скор: 51 от 52");
  await expect(list.locator("[data-lowest] li")).toHaveText([/Агент 0$/, /Агент 10$/, /Агент 20$/]);
  await expect(panel.locator("time")).toHaveAttribute("datetime", auditAt);
  await expect(list.locator("li").filter({ hasText: "Проверител" })).toContainText("Няма скор");
  await expect(list.locator("li").filter({ hasText: "Проверител" }).locator(".score-dial")).not.toHaveAttribute("data-tone");
  await page.screenshot({ animations: "disabled", path: `test-results/shots/score-panel-${width}.png` });
  await list.getByRole("textbox").fill("Агент 50"); await expect(list.locator("li")).toHaveCount(1);
  await expect(list).toContainText("10 / 10");
  await list.getByRole("button", { name: "Изчисти търсенето" }).click();
  await expect(list.getByRole("textbox")).toBeFocused();
  await expect(list.locator("li")).toHaveCount(28);
  await panel.getByRole("button", { name: "Затвори" }).click();
  await openProfile(page);
  await page.getByRole("button", { name: "Табло", exact: true }).click();
  for (const name of ["Nod", "OpenMausBot", "QM"]) await page.getByRole("checkbox", { name }).check();
  await page.screenshot({ path: `test-results/shots/score-settings-${width}.png` });
  await page.keyboard.press("Escape");await page.reload();
  await expect(strip.locator("button")).toHaveCount(7);
  await expect(strip.locator('[data-score="system"]')).toContainText("8,25");
  await expect(strip.locator('[data-score="agents"]')).toContainText("7,9");
  await page.screenshot({ path: `test-results/shots/score-all-${width}.png` });
  expect(await geometry()).toEqual({ overflow: 0, small: false, overlap: false, covered: [] });
  const nod = strip.locator('[data-score="nod"]');await expect(nod).toHaveAccessibleName(/няма скор/i);
  await nod.click();await expect(panel).toContainText("Няма скор");await expect(panel.locator("time")).toHaveAttribute("datetime", auditAt);await page.keyboard.press("Escape");
  await expect(page.locator(".map")).toBeVisible();
  await page.getByRole("button", { name: "Чат", exact: true }).click();await expect(page.locator("[data-chat-panel]")).toBeVisible();
});

test("without an audit the score buttons show no number and never reuse the planted run", async ({ page }) => {
  await login(page);
  const strip = page.getByTestId("score-strip");await expect(strip).toContainText("Няма одит");
  await expect(strip.getByRole("button", { name: /няма скор/i })).toHaveCount(4);
  await strip.locator('[data-score="system"]').click();await expect(page.getByTestId("score-panel")).toContainText("още не е свързан");
});

test("a three-day audit keeps the score colors on the strip and on each agent", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await login(page, site);await expect(page.getByRole("dialog")).toBeVisible();await page.keyboard.press("Escape");
  const snapshot = await (await page.request.get(`${site}/api/status`)).json();
  const past = new Date(Date.parse(snapshot.serverNow) - 73 * 3600000).toISOString();
  await page.route("**/api/status*", (route) => route.fulfill({ json: { ...snapshot, audit: { ...snapshot.audit, auditedAt: past } } }));
  await openProfile(page);await page.getByRole("button", { name: /Обнови сега/ }).click();await page.keyboard.press("Escape");

  const strip = page.getByTestId("score-strip");
  await expect(strip.locator("time")).toHaveText("преди 3 дни");
  await expect(strip.locator("time")).toHaveAttribute("datetime", past);
  await expect(strip).toHaveAttribute("data-old", "false");
  await expect(strip.locator('[data-score="brain"] .score-dial')).toHaveCSS("color", "rgb(220, 32, 54)");
  await expect(strip.locator('[data-score="jarvis"] .score-dial')).toHaveCSS("color", "rgb(24, 160, 90)");
  await expect(strip.locator('[data-score="agents"] .score-dial')).not.toHaveCSS("color", "rgb(115, 124, 136)");
  await strip.locator('[data-score="agents"]').click();
  const list = page.getByTestId("score-agents");
  await expect(page.getByTestId("score-panel").locator("time")).toContainText("преди 3 дни");
  for (const [label, tone, color] of [["Агент 4", "low", "rgb(220, 32, 54)"], ["Агент 5", "mid", "rgb(245, 196, 0)"], ["Агент 8", "high", "rgb(24, 160, 90)"]] as const) {
    await list.getByRole("textbox").fill(label);
    const dial = list.locator("li").filter({ hasText: new RegExp(`${label}$`) }).locator(".score-dial");
    await expect(dial).toHaveAttribute("data-tone", tone);
    await expect(dial).toHaveCSS("color", color);
  }
  await list.getByRole("textbox").fill("Проверител");
  // The breakdown inside a score is coloured by the same rule: script score, ceiling, then each factor.
  await page.keyboard.press("Escape");
  await strip.locator('[data-score="brain"]').click();
  const values = page.getByTestId("score-panel").locator(".score-value");
  await expect(values).toHaveText(["7 / 10", "8,43 / 10", "4,2 / 10", "6,1 / 10", "7 / 10", "8,43 / 10"]);
  expect(await values.evaluateAll((all) => all.map((e) => getComputedStyle(e).backgroundColor))).toEqual(
    ["rgb(245, 196, 0)", "rgb(24, 160, 90)", "rgb(220, 32, 54)", "rgb(245, 196, 0)", "rgb(245, 196, 0)", "rgb(24, 160, 90)"]);
  // The panel fades in: contrast is only meaningful once it has arrived.
  await page.getByTestId("score-panel").evaluate((e) => Promise.all(e.getAnimations().map((a) => a.finished)));
  expect((await new AxeBuilder({ page }).include('[data-testid="score-panel"]').analyze()).violations.map((v) => v.id)).toEqual([]);
  await page.screenshot({ animations: "disabled", path: "test-results/shots/score-breakdown.png" });
  await page.keyboard.press("Escape");
  await strip.locator('[data-score="agents"]').click();
  await list.getByRole("textbox").fill("Проверител");
  const missing = list.locator(".score-dial");
  await expect(missing).toContainText("Няма скор");
  await expect(missing).not.toHaveAttribute("data-tone");
  await expect(missing.locator("span")).toHaveCSS("color", "rgb(69, 77, 87)");
});

test("old and unreadable audit: date stays anchored; a broken read invents no rating", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await login(page, site);await expect(page.getByRole("dialog")).toBeVisible();await page.keyboard.press("Escape");
  const snapshot = await (await page.request.get(`${site}/api/status`)).json();
  const past = new Date(Date.now() - 97 * 3600000).toISOString();
  let old = true;
  await page.route("**/api/status*", (r) => r.fulfill({ json: { ...snapshot, audit: old ? { ...snapshot.audit, auditedAt: past } : null } }));
  const refresh = async () => { await openProfile(page); await page.getByRole("button", { name: /Обнови сега/ }).click(); await page.keyboard.press("Escape"); };
  await refresh(); const strip = page.getByTestId("score-strip");
  await expect(strip).toHaveAttribute("data-old", "true");await expect(strip.locator("time")).toHaveText("преди 4 дни");
  expect(await strip.locator(".score-dial").first().evaluate((e) => getComputedStyle(e).color)).toBe("rgb(24, 160, 90)");
  await page.screenshot({ animations: "disabled", path: "test-results/shots/score-old.png" });
  await strip.locator('[data-score="brain"]').click();const panel = page.getByTestId("score-panel");
  await expect(panel.locator("time")).toHaveAttribute("datetime", past);await expect(panel).toContainText("Стар одит");
  await page.keyboard.press("Escape");old = false;await refresh();await expect(strip).toContainText("Одитът не се чете");
  await expect(strip.getByRole("button", { name: /няма скор/i })).toHaveCount(4);
  await strip.locator('[data-score="agents"]').click();await expect(panel).toContainText("Дата на одита: няма данни");
  await expect(panel).toContainText("Със скор: 0 от 52");await expect(panel.locator("[data-lowest]")).toHaveCount(0);
});

test("one owner inbox across Alerts, Nod and OpenMausBot: Later is local and a decision retires it everywhere", async ({ page, request }) => {
  await login(page, site, "/channels/alerts");
  const nod = await page.context().newPage();const bot = await page.context().newPage();
  await nod.goto(`${site}/inbox/nod?request=notify-review-123`);await bot.goto(`${site}/inbox/openmausbot?request=notify-review-123`);
  for (const surface of [page, nod, bot]) await expect(surface.locator('[data-inbox] [data-request="notify-review-123"]')).toHaveCount(1);
  await expect(page.getByText("Няма аларми.")).toHaveCount(0);
  await expect(page.getByText("История на заявката")).toHaveCount(0);
  await nod.getByRole("button", { name: "По-късно" }).click();
  await expect(nod.getByRole("button", { name: "Покажи отложените" })).toBeVisible();
  await expect(page.locator("[data-inbox] article")).toHaveCount(1);
  await bot.getByRole("button", { name: "Откажи", exact: true }).click();
  for (const surface of [page, nod, bot]) await expect(surface.locator('[data-inbox] [data-request]')).toHaveCount(0);
  await expect(nod.getByText("Няма чакаща заявка тук.")).toBeVisible();
  await expect(page.getByText("История на заявката")).toBeVisible();
  const result = await (await page.request.get(`${site}/api/approvals`)).json();
  expect(result.items.filter((i: { status: string }) => i.status === "denied")).toHaveLength(1);
  expect((await request.get(`${site}/inbox/nod?request=notify-review-123`, { maxRedirects: 0 })).status()).toBe(307);
  await nod.close();await bot.close();
});
