import { gzipSync } from "node:zlib";
import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { login } from "./helpers";

const SIZES = [
  { name: "phone", width: 375, height: 812 },
  { name: "tablet", width: 768, height: 1024 },
  { name: "desktop", width: 1440, height: 900 },
];
const LIVE = "http://localhost:3102";
const EMPTY = "http://localhost:3103";

test("2D stays under 180 kB gzip without a WebGL download even with an old 3D preference", async ({ page: signIn, context }) => {
  await login(signIn);
  // Do not capture in-flight scripts from the sign-in navigation: a reload can invalidate their bodies.
  const page = await context.newPage();
  await page.route("**/*.js*", (route) => route.continue()); // Cold cache on the authenticated route.
  const scripts: Promise<Buffer>[] = [];
  page.on("response", (r) => { if (r.request().resourceType() === "script" && r.ok()) scripts.push(r.body()); });
  const size = (files: Buffer[]) => files.reduce((sum, file) => sum + gzipSync(file).length, 0);
  await page.addInitScript(() => localStorage.setItem("liveos-prefs", JSON.stringify({ map: "3d" })));
  await page.goto("/");
  await expect(page.locator('.map-node[data-node="archestra"]')).toBeVisible();
  await expect(page.locator("canvas")).toHaveCount(0);
  await page.waitForLoadState("networkidle"); // also what is asked for right after the first paint
  const initial = await Promise.all(scripts.splice(0));
  expect(initial.length).toBeGreaterThan(0);
  expect(initial.some((file) => file.includes("THREE.WebGLRenderer"))).toBe(false);
  console.info(`Map initial JS: ${size(initial)} bytes gzip`);
  expect(size(initial)).toBeLessThanOrEqual(180_000);
  await expect(page.locator("[data-map-switch], .map-stage canvas")).toHaveCount(0);
});

for (const size of SIZES) {
  test.describe(size.name, () => {
    test.use({ viewport: { width: size.width, height: size.height } });

    test("every screen fits, reads and passes accessibility checks", async ({ page }) => {
      const offsite: string[] = [];
      page.on("request", (r) => { if (!r.url().startsWith("http://localhost:3101") && !r.url().startsWith("data:")) offsite.push(r.url()); });
      await login(page);
      for (const path of ["/", "/?node=archestra", "/?node=corpus", "/systems", "/channels/alerts", "/channels/reports", "/channels/learning", "/channels/scripts", "/channels/diagnostics"]) {
        await page.goto(path);
        await expect(page.getByTestId("mock-notice")).toBeVisible();
        await page.evaluate(() => document.fonts.ready);
        await page.waitForTimeout(300);
        const layout = await page.evaluate(() => ({
          overflow: document.documentElement.scrollWidth - window.innerWidth,
          innerScroll: [...document.querySelectorAll("body *")].filter((e) => {
            const style = getComputedStyle(e);
            return /auto|scroll/.test(style.overflowY + style.overflowX) && e.scrollHeight > e.clientHeight + 1;
          }).length,
        }));
        expect(layout, path).toEqual({ overflow: 0, innerScroll: 0 });
        const { violations } = await new AxeBuilder({ page }).analyze();
        expect(violations.map((v) => `${v.id}: ${v.nodes[0]?.html}`), path).toEqual([]);
        await page.screenshot({ path: `test-results/shots/${size.name}${path.replace(/\W+/g, "-")}.png`, fullPage: true });
      }
      const fonts = await page.evaluate(() => [...document.fonts].filter((f) => f.status === "loaded").map((f) => f.family.replaceAll('"', "")));
      expect(fonts).toEqual(expect.arrayContaining(["Sofia Sans Variable", "JetBrains Mono Variable"]));
      expect(offsite).toEqual([]);
    });

    test("map labels do not overlap each other", async ({ page }) => {
      await login(page);
      const boxes = await page.locator(".map-node").evaluateAll((nodes) =>
        nodes.flatMap((n) => [...n.querySelectorAll(":scope > span:not(:first-child)")].map((s) => {
          const r = s.getBoundingClientRect();
          return { id: (n as HTMLElement).dataset.node, x: r.x, y: r.y, r: r.right, b: r.bottom };
        })));
      const clashes = boxes.flatMap((a, i) => boxes.slice(i + 1)
        .filter((b) => a.id !== b.id && a.x < b.r && b.x < a.r && a.y < b.b && b.y < a.b)
        .map((b) => `${a.id} / ${b.id}`));
      expect(clashes).toEqual([]);
      expect(boxes.every((b) => b.x >= 0 && b.r <= size.width)).toBe(true);
    });

    test("every building opens its own details", async ({ page }) => {
      await login(page);
      const nodes = page.locator(".map-node:not(.map-unit)");
      await expect(nodes).toHaveCount(14); // 13 visible pillars and Jarvis, never the vault
      const icon = (id: string) => page.locator(`[data-node="${id}"] .bld`).evaluate((el) => el.getBoundingClientRect().width);
      expect(await icon("ops-scripts")).toBeLessThan(await icon("ninerouter") * 0.8);
      for (const node of await nodes.all()) {
        const label = await node.locator(":scope > span").nth(1).innerText();
        // A real click at the building itself, so a covered building fails the test.
        await node.click();
        await expect(page.getByRole("heading", { level: 2, name: label, exact: true })).toBeFocused();
        await expect(node).toHaveAttribute("aria-pressed", "true");
        // Below 1024 px the open part covers the map, so it has to be closed first.
        if (size.width < 1024) {
          await page.getByRole("button", { name: "Затвори" }).click();
          await expect(node).toBeFocused();
        }
      }
    });
  });
}

test("follow a stopped agent from the first screen, and use Back", async ({ page }) => {
  await login(page);
  await expect(page.getByTestId("verdict")).toHaveText("2 проблема");
  await page.getByRole("button", { name: /^Researcher/ }).click();
  await expect(page.getByTestId("node-panel")).toContainText("Липсва достъп до инструмента");
  await page.getByRole("button", { name: "Към Archestra" }).click();
  await expect(page.getByRole("heading", { name: "Archestra", exact: true })).toBeVisible();
  await page.goBack();
  await expect(page.getByRole("heading", { name: "Researcher" })).toBeVisible();
  await page.getByRole("button", { name: "Затвори" }).click();
  await expect(page.getByRole("heading", { name: "Критични грешки" })).toBeVisible();
});

test("stale, unconnected and stopped look different", async ({ page }) => {
  await login(page);
  await expect(page.locator('[data-node="corpus"]')).toHaveAttribute("data-state", "unknown");
  await expect(page.locator('[data-node="corpus"]')).toContainText("Няма данни 14 мин");
  await expect(page.locator('[data-node="vault"]')).toHaveCount(0);
  await expect(page.locator('[data-node="archestra"]')).toContainText("1 проблем вътре");
  await page.goto("/systems");
  const vault = page.locator("summary").filter({ hasText: "Сейф" });
  await expect(vault).toContainText("Не е свързано");
  await vault.click();
  await page.getByRole("link", { name: "Подробности: Сейф" }).click();
  await expect(page.locator("#node-title")).toHaveText("Сейф");
  await expect(page.locator('[data-node="vault"]')).toHaveCount(0);
});

test("channels: five feeds, each message leads to its place on the map", async ({ page }) => {
  await login(page);
  const nav = page.getByRole("navigation");
  for (const name of ["Доклади", "Учене", "Скриптове", "Диагностика", "Аларми"]) {
    await nav.getByRole("link", { name }).click();
    await expect(page.getByRole("heading", { level: 1, name })).toBeVisible();
    await expect(page.getByRole("article").first()).toBeVisible();
  }
  await page.getByRole("link", { name: "Виж Researcher" }).click();
  await expect(page.getByTestId("node-panel")).toContainText("Researcher");
});

test("the list opens with a tap and leads to the map", async ({ page }) => {
  await login(page);
  await page.goto("/systems");
  await expect(page.locator("summary").filter({ hasText: "Archestra" })).toContainText("1 проблем вътре");
  const search = page.getByRole("searchbox", { name: "Търси във всички системи" });
  await search.fill("гАрАж");
  await expect(page.getByRole("link", { name: /Гараж ·/ })).toHaveAttribute("href", "/?view=garage");
  await search.fill("DevOps");
  await expect(page.getByRole("link", { name: /^DevOps Agent/ })).toBeVisible();
  await search.fill("");
  await page.locator("summary").filter({ hasText: "Archestra" }).click();
  await page.getByRole("link", { name: /^DevOps Agent/ }).click();
  await expect(page.getByTestId("node-panel")).toContainText("Прави промените по системата");
});

test("losing the connection is said out loud, and an ended session goes to login", async ({ page }) => {
  await page.clock.install();
  await login(page);
  await page.waitForLoadState("networkidle"); // the clock stands still, so its timers must be there before it is moved
  await page.route("**/api/status", (route) => route.abort());
  await page.clock.runFor(35_000);
  await expect(page.getByRole("banner")).toContainText("Няма връзка с Live OS");
  await page.clock.runFor(200_000);
  await expect(page.getByTestId("verdict")).toContainText("няма свежи данни");
  await page.unroute("**/api/status");
  await page.context().clearCookies();
  await page.clock.runFor(35_000);
  await expect(page).toHaveURL(/\/login/);
});

test("the header says how many problems there are, on every page and width, and leads to them", async ({ page }) => {
  await login(page);
  const chip = page.locator("[data-problems]");
  for (const width of [320, 375, 393, 768, 1024, 1280, 1408, 1440, 1920]) {
    await page.setViewportSize({ width, height: 852 });
    await expect(chip).toHaveText("2критични");
    await expect(chip).toBeInViewport({ ratio: 1 });
    // One row: the logo, the sign and the profile stand on one line, and none lies over another.
    const boxes = await page.locator("header a:not(nav a), header [data-problems], header button[aria-controls]").evaluateAll((all) =>
      [...new Set(all)].map((e) => e.getBoundingClientRect()).map((r) => ({ x: r.x, right: r.right, middle: r.y + r.height / 2 })).sort((a, b) => a.x - b.x));
    expect(boxes.every((b, i) => Math.abs(b.middle - boxes[0]!.middle) < 5 && (i === 0 || b.x >= boxes[i - 1]!.right)), `${width}px`).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), `${width}px`).toBe(0);
  }
  // No big sentence over the map any more.
  expect(await page.getByTestId("verdict").evaluate((e) => e.getBoundingClientRect().height)).toBeLessThanOrEqual(1);
  await chip.click();
  await expect(page.getByRole("heading", { level: 1, name: "Диагностика" })).toBeVisible();
  await expect(page.locator('[data-trouble="blocked"]').getByRole("link")).toHaveCount(2);
  await expect(page.locator('[data-trouble="stale"]')).toContainText("Corpus");
  await expect(page.locator('[data-trouble="stopped"]')).toContainText("Karakeep");
  await expect(chip).toHaveText("2критични");
});

test("no building, open or not, has a dark outline", async ({ page }) => {
  await login(page);
  const dark = () => page.locator(".map-node .plate, .map-badge").evaluateAll((all) => all.filter((e) => {
    const s = getComputedStyle(e);
    const color = e.matches(".plate") ? s.stroke : s.borderTopColor;
    const wide = e.matches(".plate") ? parseFloat(s.strokeWidth) : parseFloat(s.borderTopWidth);
    return wide > 0 && color.startsWith("rgb") && color.match(/\d+/g)!.slice(0, 3).every((v) => Number(v) < 100);
  }).length);
  expect(await dark()).toBe(0);
  await page.locator('[data-node="archestra"]').click();
  await expect(page.locator('[data-node="archestra"]')).toHaveAttribute("aria-pressed", "true");
  expect(await dark()).toBe(0);
});

test("nothing connected: says so and pretends nothing", async ({ page }) => {
  await login(page, EMPTY);
  await expect(page.getByTestId("mock-notice")).toHaveCount(0);
  await expect(page.getByTestId("verdict")).toHaveText("Още няма свързани системи");
  await expect(page.locator('.map-node[data-state="not_connected"]')).toHaveCount(13);
  await expect(page.locator('[data-node="vault"]')).toHaveCount(0);
  await page.screenshot({ path: "test-results/shots/empty-map.png", fullPage: true });
  await page.goto(`${EMPTY}/channels/alerts`);
  await expect(page.getByText("Каналът още не е свързан")).toBeVisible();
});

for (const [when, base, database, baalda] of [["before", EMPTY, "not_connected", "not_connected"], ["after", "", "unknown", "ok"]] as const) {
  test(`the database and Baalda are named on the map, ${when} they are connected`, async ({ page }) => {
    await login(page, base);
    await expect(page.locator('[data-node="baalda"]')).toHaveAttribute("data-state", baalda);
    await expect(page.locator('[data-node="corpus"]')).toHaveAttribute("data-state", database);
    for (const width of [320, 375, 768, 1024, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      await expect(page.locator('[data-node="baalda"]').getByText("Baalda", { exact: true })).toBeVisible();
      const name = page.locator('[data-node="corpus"]').getByText("База DuckDB / Corpus", { exact: true });
      await expect(name).toBeVisible();
      // All of it, not a name cut off by the two-line limit.
      expect(await name.evaluate((e) => e.scrollHeight - e.clientHeight), `${width}px`).toBeLessThanOrEqual(1);
      await page.screenshot({ path: `test-results/shots/pillars-${when}-${width}.png`, fullPage: true });
    }
  });
}

test("live source: real rows appear, extra fields stay on the server, an outage keeps the last state", async ({ page, request }) => {
  await request.get("http://localhost:3190/set?mode=ok");
  await login(page, LIVE);
  await expect(page.getByTestId("mock-notice")).toHaveCount(0);
  await page.locator('[data-node="archestra"]').click();
  await expect(page.getByTestId("node-panel")).toContainText("Нов MCP");
  const body = await (await page.request.get(`${LIVE}/api/status`)).text();
  expect(body).not.toMatch(/LEAK-CANARY|e2e-read-key|3190/);

  await page.goto(`${LIVE}/channels/alerts`);
  await expect(page.getByText("Истинска аларма от източника")).toBeVisible();

  await request.get("http://localhost:3190/set?mode=down");
  await page.waitForTimeout(21_000); // the server cache
  await page.goto(LIVE);
  await expect(page.getByRole("banner")).toContainText("Източникът не отговаря");
  await expect(page.locator('[data-node="brain"]')).toHaveAttribute("data-state", "ok");
  await request.get("http://localhost:3190/set?mode=ok");
});
