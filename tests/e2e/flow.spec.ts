import { type Page, expect, test } from "@playwright/test";
import type { StatusView } from "@/lib/contract";
import { login } from "./helpers";

/** Its own documents, so that every movement in a test comes from an event that the test made. */
async function scripted(page: Page) {
  const body = (await (await page.request.get("/api/status")).json()) as StatusView;
  let current = body;
  await page.route("**/api/status", (route) => route.fulfill({ json: current }));
  /** `used`: what had traffic. `failed`: what ended in an error. */
  return async (seconds: number, used: string[], failed: string[] = []) => {
    const at = new Date(Date.parse(body.serverNow) + seconds * 1000).toISOString();
    const mark = (id: string) => ({ active: used.includes(id), failed: failed.includes(id) || undefined });
    current = {
      ...body, serverNow: at, source: { ...body.source, generatedAt: at },
      nodes: body.nodes.map((n) => ({ ...n, observedAt: n.observedAt && at, ...mark(n.id) })),
      links: [...body.links.filter((l) => l.to !== "brain" && l.from !== "jarvis"), { from: "archestra", to: "brain", active: false }]
        .map((l) => ({ ...l, ...mark(l.to) })),
    };
    const done = page.waitForResponse("**/api/status");
    await page.evaluate(() => {
      const before = Date.now;
      Date.now = () => before() + 60_000;
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await done;
  };
}
const GITHUB = "archestra/mcp/github";
const layer = (page: Page) => page.locator(".flow-layer:visible");
const running = (page: Page) => page.evaluate(() => document.getAnimations().filter((a) => a.playState === "running").length);

// Native SVG motion is independent of the short CSS/GSAP pulse. Check the painted stroke, not just the markup.
async function stillFlowing(page: Page) {
  const currents = page.locator("svg:visible > [data-line-flow]");
  await expect(currents.locator("animate")).toHaveCount(2);
  await expect(page.locator('[data-line-flow$="register"]')).toHaveCount(0);
  const brain = page.locator('svg:visible > [data-line-flow="archestra>brain"] path').last();
  expect(await brain.evaluate((p) => [...document.querySelectorAll('path[data-link="active"], [data-link="active"] .path-live')]
    .some((line) => line.getAttribute("d") === p.getAttribute("d")))).toBe(true);
  const offset = () => brain.evaluate((p) => parseFloat(getComputedStyle(p).strokeDashoffset));
  const shot = (n: number) => page.screenshot({ path: `test-results/shots/dots-2d-${page.viewportSize()!.width}-${n}.png`, fullPage: true });
  await shot(1);
  const start = await offset();
  await expect.poll(async () => Math.abs(await offset() - start)).toBeGreaterThan(3);
  await shot(2);
}

for (const [width, height] of [[375, 812], [1440, 900]] as const) {
  test(`${width}px 2D: the node answers once, dots keep moving until traffic ends`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await login(page);
    const next = await scripted(page);
    await next(60, []);
    await expect(layer(page)).toHaveCount(0);
    await expect.poll(() => running(page)).toBe(0);
    // Nothing happened, so not one style on the map changes and no frame is asked for.
    const idle = await page.evaluate(async () => {
      let frames = 0, changes = 0;
      const raf = window.requestAnimationFrame;
      window.requestAnimationFrame = (f) => { frames++; return raf(f); };
      const watch = new MutationObserver((list) => { changes += list.length; });
      watch.observe(document.querySelector(".map")!, { attributes: true, childList: true, subtree: true });
      await new Promise((r) => setTimeout(r, 3000));
      watch.disconnect();
      window.requestAnimationFrame = raf;
      return { frames, changes };
    });
    expect(idle).toEqual({ frames: 0, changes: 0 });

    await page.evaluate(() => {
      const w = window as unknown as { seen: Record<string, number>; count: Record<string, number> };
      w.seen = {};
      w.count = {};
      document.addEventListener("animationstart", (e) => {
        const t = e.target as Element;
        const where = t.closest("[data-stream]")?.getAttribute("data-stream") ?? t.closest("[data-node]")?.getAttribute("data-node");
        w.seen[`${e.animationName} ${where}`] ??= performance.now();
        w.count[`${e.animationName} ${where}`] = (w.count[`${e.animationName} ${where}`] ?? 0) + 1;
      });
    });
    await next(120, [GITHUB, "brain"]);
    await expect(layer(page).locator("[data-stream]")).toHaveCount(2);
    // The road of a stream begins at Archestra and ends at the node.
    const ends = await page.evaluate((id) => {
      const middle = (e: Element) => { const r = e.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; };
      const path = [...document.querySelectorAll<SVGPathElement>(`.flow-layer [data-stream="${id}"] .flow-head`)].find((e) => e.checkVisibility())!;
      const at = (length: number) => { const p = path.getPointAtLength(length).matrixTransform(path.getScreenCTM()!); return { x: p.x, y: p.y }; };
      const far = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.hypot(a.x - b.x, a.y - b.y);
      const bld = (node: string) => { const e = document.querySelector(`[data-node="${node}"] .bld`)!; return { ...middle(e), size: e.getBoundingClientRect().width }; };
      const [from, to] = [bld("archestra"), bld(id)];
      return { start: far(at(0), from) < from.size, end: far(at(path.getTotalLength()), to) < to.size };
    }, GITHUB);
    expect(ends).toEqual({ start: true, end: true });
    await page.waitForTimeout(1100);
    await page.screenshot({ path: `test-results/shots/flow-${width}.png` });
    await expect(layer(page)).toHaveCount(0, { timeout: 6000 });
    const seen = await page.evaluate(() => (window as unknown as { seen: Record<string, number> }).seen);
    const count = await page.evaluate(() => (window as unknown as { count: Record<string, number> }).count);
    expect([count[`wave ${GITHUB}`], count[`hop ${GITHUB}`], count["wave brain"], count["hop brain"]]).toEqual([1, 1, 1, 1]);
    for (const id of [GITHUB, "brain"]) {
      const left = seen[`flow ${id === "brain" ? "archestra>brain" : id}`]!;
      expect(seen[`wave ${id}`]! - left, id).toBeGreaterThan(1500);
      expect(seen[`wave ${id}`]! - left, id).toBeLessThan(2400);
    }
    expect(Object.keys(seen).filter((k) => /baalda|register|ninerouter/.test(k))).toEqual([]);
    await expect.poll(() => running(page)).toBe(0);

    // The same snapshot again is no news. An error is red.
    await next(120, [GITHUB, "brain"]);
    await page.waitForTimeout(400);
    await expect(layer(page)).toHaveCount(0);
    await stillFlowing(page);
    await next(180, [GITHUB], [GITHUB]);
    await expect(layer(page).locator(`[data-stream="${GITHUB}"]`)).toHaveAttribute("data-failed", "true");
    await expect(page.locator('[data-line-flow="archestra>brain"]')).toHaveCount(0);
    await next(240, []);
    await expect(page.locator("[data-line-flow]")).toHaveCount(0);
  });
}

test("9Router stands without a line on the 2D map", async ({ page }) => {
  await login(page);
  await expect(page.locator('[data-link]').first()).toBeAttached();
  const status = (await (await page.request.get("/api/status")).json()) as StatusView;
  expect(status.links.filter((l) => l.from === "ninerouter" || l.to === "ninerouter")).toEqual([]);
  await expect(page.locator('.map-node[data-node="ninerouter"]')).toBeVisible();
});

test("less movement asked for: no packets at all", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await login(page);
  const next = await scripted(page);
  await next(60, [GITHUB]);
  await page.waitForTimeout(300);
  expect(await running(page)).toBe(0);
  await expect(page.locator("[data-line-flow]")).toHaveCount(0);
  expect(await page.locator(".flow path").evaluateAll((all) => all.every((p) => getComputedStyle(p).opacity === "0"))).toBe(true);
});

// 3D is parked by owner decision (2026-12-27). Keep these checks for its return.
test.skip("375px 3D: the same stream, once, and the buildings are not drawn again for it", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await login(page);
  await page.getByRole("button", { name: "Към 3D карта" }).click();
  const lights = page.locator("[data-traffic]");
  await expect(page.locator("[data-testid=map3d] canvas")).toBeVisible();
  const next = await scripted(page);
  await next(60, []);
  await expect(lights).toHaveAttribute("opacity", "0");
  await next(120, [GITHUB, "brain"], ["brain"]);
  await expect(lights).toHaveAttribute("opacity", "1");
  await expect(lights.locator("[data-stream]")).toHaveCount(2);
  await expect(lights.locator('[data-stream$=">brain"]')).toHaveAttribute("stroke", "#d92d20");
  await page.waitForTimeout(900);
  await page.screenshot({ path: "test-results/shots/flow-3d-375.png", fullPage: true });
  await expect(lights).toHaveAttribute("opacity", "0", { timeout: 6000 });
  // Asleep again: gsap stops its own clock a moment later.
  await page.waitForTimeout(3000);
  const still = await page.evaluate(async () => {
    const g = document.querySelector("[data-traffic]")!;
    const before = g.getAttribute("stroke-dashoffset");
    await new Promise((r) => setTimeout(r, 1000));
    return before === g.getAttribute("stroke-dashoffset");
  });
  expect(still).toBe(true);
});

test("a phone four times slower still runs the stream smoothly", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await login(page);
  const next = await scripted(page);
  await next(60, []);
  await expect(layer(page)).toHaveCount(0);
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 });
  await next(120, [GITHUB, "archestra/mcp/kaneo", "archestra/mcp/notify", "archestra/mcp/gmail", "brain", "register", "coolify", "baalda"]);
  await expect(layer(page)).toHaveCount(1);
  const fps = await page.evaluate(() => new Promise<number>((done) => {
    let frames = 0; const start = performance.now();
    const tick = (now: number) => { frames++; if (now - start > 1500) done((frames * 1000) / (now - start)); else requestAnimationFrame(tick); };
    requestAnimationFrame(tick);
  }));
  test.info().annotations.push({ type: "fps", description: fps.toFixed(0) });
  console.log(`stream on a 4x slower phone: ${fps.toFixed(0)} fps`);
  expect(fps).toBeGreaterThan(24);
});
