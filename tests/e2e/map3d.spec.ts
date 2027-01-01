import { gzipSync } from "node:zlib";
import AxeBuilder from "@axe-core/playwright";
import { type Page, expect, test } from "@playwright/test";
import type { StatusView } from "@/lib/contract";
import { login } from "./helpers";

test.skip(true, "3D is parked by owner decision (2026-12-27). Keep these checks for its return.");

const enter = (page: Page) => page.getByRole("button", { name: "Към 3D карта" }).click();
const scene = (page: Page) => page.getByTestId("map3d");
async function start(page: Page) {
  await login(page);
  await enter(page);
  await expect(scene(page).locator("canvas")).toBeVisible();
}

test("initial JS fits 190 kB and opt-in 3D fits 180 kB gzip; no WebGL download on the default view", async ({ page: signIn, context }) => {
  await login(signIn);
  // Do not capture in-flight scripts from the sign-in navigation: a reload can invalidate their bodies.
  const page = await context.newPage();
  await page.route("**/*.js*", (route) => route.continue()); // Cold cache on the authenticated route.
  const scripts: Promise<Buffer>[] = [];
  page.on("response", (r) => { if (r.request().resourceType() === "script" && r.ok()) scripts.push(r.body()); });
  const size = (files: Buffer[]) => files.reduce((sum, file) => sum + gzipSync(file).length, 0);
  await page.goto("/");
  await expect(page.locator('.map-node[data-node="archestra"]')).toBeVisible();
  await expect(page.locator("canvas")).toHaveCount(0);
  await page.waitForLoadState("networkidle"); // also what is asked for right after the first paint
  const initial = await Promise.all(scripts.splice(0));
  expect(initial.length).toBeGreaterThan(0);
  expect(initial.some((file) => file.includes("THREE.WebGLRenderer"))).toBe(false);
  console.info(`Map initial JS: ${size(initial)} bytes gzip`);
  expect(size(initial)).toBeLessThanOrEqual(190_000);
  await enter(page);
  await expect(scene(page).locator("canvas")).toBeVisible();
  const deferred = await Promise.all(scripts);
  expect(deferred.some((file) => file.includes("THREE.WebGLRenderer"))).toBe(true);
  console.info(`Map deferred 3D: ${size(deferred)} bytes gzip`);
  expect(size(deferred)).toBeLessThanOrEqual(180_000);
  await page.getByRole("button", { name: "Към 2D карта" }).click();
  await expect(scene(page)).toHaveCount(0);
  await expect(page.locator('.map-node[data-node="archestra"]')).toBeVisible();
});

for (const [width, height] of [[375, 812], [768, 1024], [1440, 900]] as const) {
  test(`${width}px: one projection, no collisions, accessible details and keyboard return`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await start(page);
    const map = scene(page);
    await page.evaluate(() => document.fonts.ready);
    await expect(map.locator('[data-node="corpus"]')).toContainText("Няма данни");
    await expect(map.locator('[data-node="vault"]')).toHaveAttribute("data-state", "not_connected");
    await expect(map.locator('[data-node="archestra"]')).toContainText("1 проблем вътре");
    const github = map.locator('[data-node="archestra/mcp/github"]');
    await expect(github).toHaveAccessibleName(/GitHub.*Изправно.*41.*инструмента.*Обхват: Цялата фабрика/);
    const geometry = await map.evaluate((m) => {
      const buttons = [...m.querySelectorAll("button")].map((b) => b.getBoundingClientRect());
      const canvas = m.querySelector("canvas")!;
      return {
        collision: buttons.some((a, i) => buttons.slice(i + 1).some((b) =>
          a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top)),
        small: buttons.some((b) => b.width < 44 || b.height < 44),
        overflow: document.documentElement.scrollWidth - innerWidth,
        smallType: [...m.querySelectorAll("button span")].some((e) =>
          e.clientWidth > 1 && e.textContent && parseFloat(getComputedStyle(e).fontSize) < 16),
        pixels: canvas.width * canvas.height,
      };
    });
    expect(geometry).toMatchObject({ collision: false, small: false, smallType: false, overflow: 0 });
    expect(geometry.pixels).toBeGreaterThan(0);
    expect(geometry.pixels).toBeLessThanOrEqual(1_600_000);
    const { violations } = await new AxeBuilder({ page }).analyze();
    expect(violations.map((v) => `${v.id}: ${v.nodes[0]?.html}`)).toEqual([]);
    await page.screenshot({ path: `test-results/shots/map3d-${width}.png`, fullPage: true });
    await github.click();
    await expect(page.getByRole("heading", { name: "GitHub", exact: true })).toBeInViewport();
    await expect(github).toHaveAttribute("aria-pressed", "true");
    await page.getByRole("button", { name: "Затвори" }).click();
    await expect(github).toBeFocused();
    await map.getByRole("button", { name: /Следващи MCP/ }).click();
    await expect(github).toHaveCount(0);
    await map.getByRole("button", { name: /Предишни MCP/ }).click();
    await expect(github).toBeVisible();
    const core = map.locator('[data-node="archestra"]');
    await core.press("Enter");
    await expect(page.locator("#node-title")).toBeFocused();
    await page.getByTestId("node-panel").getByRole("button", { name: /^Researcher/ }).click();
    await expect(page.locator("#node-title")).toHaveText("Researcher");
    await expect(core).toHaveAttribute("aria-pressed", "true");
    await page.getByRole("button", { name: "Затвори" }).press("Enter");
    await expect(core).toBeFocused();
  });
}

test("a fresh traffic report makes exactly one pass; no replay on poll, resize or view switch", async ({ page }) => {
  await start(page);
  const layer = scene(page).locator("[data-traffic]");
  await expect(layer).toHaveAttribute("opacity", "0");
  await layer.evaluate((g) => {
    const observer = new MutationObserver((records) => {
      if (g.getAttribute("opacity") === "1" && records.some((r) => r.oldValue === "0")) {
        g.setAttribute("data-starts", String(1 + Number(g.getAttribute("data-starts"))));
      }
    });
    observer.observe(g, { attributes: true, attributeFilter: ["opacity"], attributeOldValue: true });
  });
  const status = (await (await page.request.get("/api/status")).json()) as StatusView;
  let current = status;
  await page.route("**/api/status", (r) => r.fulfill({ json: current }));
  let seq = 0;
  const publish = async (seconds: number, active: boolean) => {
    const at = new Date(Date.parse(status.serverNow) + seconds * 1000).toISOString();
    const label = `Brain ${++seq}`;
    current = {
      ...status, serverNow: at, source: { ...status.source, generatedAt: at },
      nodes: status.nodes.map((n) => n.id === "brain" ? { ...n, label, active, observedAt: at } : { ...n, active: false }),
      links: [{ from: "archestra", to: "brain", active }],
    };
    await page.evaluate(() => {
      const before = Date.now;
      Date.now = () => before() + 60_000;
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await expect(scene(page).locator('[data-node="brain"]')).toContainText(label);
  };
  await publish(5, false);
  await expect(layer.locator("*")).toHaveCount(0);
  await publish(10, true);
  await expect(layer).toHaveAttribute("opacity", "1");
  await expect.poll(() => layer.evaluate((g) => Number(g.getAttribute("stroke-dashoffset")))).toBeLessThan(0);
  await expect(layer).toHaveAttribute("opacity", "0");
  await publish(10, true);
  await page.setViewportSize({ width: 375, height: 812 });
  await expect(layer).toHaveAttribute("data-starts", "1");
  await page.getByRole("button", { name: "Към 2D карта" }).click();
  await expect(page.locator(".flow-layer")).toHaveCount(0);
});

test("a low-memory device stays on the usable flat map without fetching the 3D chunk", async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(navigator, "deviceMemory", { value: 3 }));
  await login(page);
  const requested: string[] = [];
  // Only the 3D code counts. A list that came on the screen may ask for its buttons at the same time.
  page.on("response", (r) => { if (r.request().resourceType() === "script") void r.text().then((code) => { if (code.includes("THREE.WebGLRenderer")) requested.push(r.url()); }); });
  await enter(page);
  await expect(page.getByRole("status").filter({ hasText: /остава в 2D/ })).toBeVisible();
  await page.waitForLoadState("networkidle");
  expect(requested).toEqual([]);
  await page.locator('.map-node[data-node="brain"]').click();
  await expect(page.locator("#node-title")).toHaveText("Brain");
});

test("a failed download falls back, and the retry really tries again", async ({ page }) => {
  await login(page);
  await page.waitForLoadState("networkidle");
  await page.route("**/_next/static/chunks/**", (route) => route.abort());
  await enter(page);
  const retry = page.getByRole("button", { name: "Повтори 3D" });
  await expect(retry).toBeVisible();
  await expect(page.locator('.map-node[data-node="archestra"]')).toBeVisible();
  await page.unroute("**/_next/static/chunks/**");
  await retry.click();
  await expect(scene(page).locator("canvas")).toBeVisible();
});

test("touch targets stay apart at every phone width, also with the longest status", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 812 });
  await start(page);
  for (let width = 320; width <= 440; width += 5) {
    await page.setViewportSize({ width, height: 812 });
    const collisions = () => scene(page).evaluate((map) => {
      const all = [...map.querySelectorAll<HTMLElement>("[data-node]")].map((e) => ({ id: e.dataset.node, box: e.getBoundingClientRect() }));
      return all.flatMap((a, i) => all.slice(i + 1).filter((b) => a.box.left < b.box.right && a.box.right > b.box.left &&
        a.box.top < b.box.bottom && a.box.bottom > b.box.top).map((b) => `${a.id} x ${b.id}`));
    });
    await expect.poll(collisions, { message: `${width}px` }).toEqual([]);
  }
});

test("WebGL initialization failure never takes down the working map", async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(HTMLCanvasElement.prototype, "getContext", { value: () => null }));
  await login(page);
  await enter(page);
  await expect(page.getByText(/остава в 2D/)).toBeVisible();
  await expect(page.locator("canvas")).toHaveCount(0);
  await expect(page.locator('.map-node[data-node="archestra"]')).toBeVisible();
});

test("losing the context returns to 2D without losing selection; explicit retry creates a single surface", async ({ page }) => {
  await start(page);
  await scene(page).locator('[data-node="brain"]').click();
  await expect(page.locator("#node-title")).toHaveText("Brain");
  await scene(page).locator("canvas").evaluate((canvas: HTMLCanvasElement) => canvas.getContext("webgl2")!.getExtension("WEBGL_lose_context")!.loseContext());
  await expect(page.locator('.map-node[data-node="brain"]')).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("#node-title")).toHaveText("Brain");
  await page.getByRole("button", { name: "Повтори 3D" }).click();
  await expect(scene(page).locator("canvas")).toHaveCount(1);
  await expect(scene(page).locator('[data-node="brain"]')).toHaveAttribute("aria-pressed", "true");
});


test("reduced motion keeps 2D both before and during a 3D visit", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await login(page);
  await enter(page);
  await expect(page.getByText(/остава в 2D/)).toBeVisible();
  await expect(scene(page)).toHaveCount(0);
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.getByRole("button", { name: "Повтори 3D" }).click();
  await expect(scene(page).locator("canvas")).toBeVisible();
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect(page.locator('.map-node[data-node="brain"]')).toBeVisible();
  await expect(scene(page)).toHaveCount(0);
});

test("a sustained slow frame clock falls back, leaving the details usable", async ({ page }) => {
  await start(page);
  const status = (await (await page.request.get("/api/status")).json()) as StatusView;
  const at = new Date(Date.parse(status.serverNow) + 30_000).toISOString();
  await page.route("**/api/status", (route) => route.fulfill({ json: {
    ...status, serverNow: at, source: { ...status.source, generatedAt: at },
    nodes: status.nodes.map((n) => ({ ...n, observedAt: at })),
  } }));
  await page.evaluate(() => {
    const raf = window.requestAnimationFrame.bind(window);
    window.requestAnimationFrame = (cb) => raf((t) => cb(t * 4));
    const before = Date.now;
    Date.now = () => before() + 60_000;
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await expect(page.getByText(/остава в 2D/)).toBeVisible();
  await page.locator('.map-node[data-node="archestra"]').click();
  await expect(page.locator("#node-title")).toHaveText("Archestra");
});
