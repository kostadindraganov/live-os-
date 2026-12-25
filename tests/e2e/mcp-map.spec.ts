import { type Page, expect, test } from "@playwright/test";
import type { StatusView } from "@/lib/contract";
import { login } from "./helpers";

const units = (page: Page) => page.locator(".map-unit:visible");

/** Serves this browser its own documents, so every event in a test is one the test made. */
async function scripted(page: Page) {
  const body = (await (await page.request.get("/api/status")).json()) as StatusView;
  let current = body;
  await page.route("**/api/status", (route) => route.fulfill({ json: current }));
  return async (change: (nodes: StatusView["nodes"]) => StatusView["nodes"], seconds: number) => {
    current = {
      ...body, nodes: change(structuredClone(body.nodes)),
      source: { ...body.source, generatedAt: new Date(Date.parse(body.source.generatedAt!) + seconds * 1000).toISOString() },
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

for (const [name, width, height, first] of [["phone", 375, 812, 9], ["desktop", 1440, 900, 16]] as const) {
  test(`${name}: MCP servers stand on the map, on a road from Archestra`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await login(page);
    await expect(page.getByRole("heading", { name: /MCP сървъри към Archestra/ })).toContainText("20");
    await expect(units(page)).toHaveCount(first);
    await expect(page.locator(`[data-roads="${first}"]:visible`)).toHaveCount(1);
    const github = page.locator('.map-unit[data-node="archestra/mcp/github"]');
    await expect(github.locator("[data-tools]")).toHaveAttribute("data-tools", "41");
    await expect(github.locator("[data-scope]")).toHaveAttribute("data-scope", "org");
    await expect(github).toHaveAccessibleName(/GitHub.*Изправно.*41.*инструмента.*Обхват: Цялата фабрика/);
    await page.waitForTimeout(2000);
    await page.screenshot({ path: `test-results/shots/mcp-${name}.png`, fullPage: true });

    await page.getByRole("button", { name: "Покажи всички 20 MCP сървъра" }).click();
    await expect(units(page)).toHaveCount(20);
    const clashes = await page.locator(".map-node:visible").evaluateAll((nodes) => {
      const boxes = nodes.flatMap((n) => [...n.querySelectorAll(":scope > .map-label")].map((l) => ({ id: (n as HTMLElement).dataset.node, r: l.getBoundingClientRect() })));
      return boxes.flatMap((a, i) => boxes.slice(i + 1).filter((b) => a.id !== b.id && a.r.x < b.r.right && b.r.x < a.r.right && a.r.y < b.r.bottom && b.r.y < a.r.bottom).map((b) => `${a.id} / ${b.id}`));
    });
    expect(clashes).toEqual([]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBe(0);
    await page.screenshot({ path: `test-results/shots/mcp-${name}-all.png`, fullPage: true });

    await github.click();
    const panel = page.getByTestId("node-panel");
    await expect(panel).toContainText("MCP сървър в Archestra");
    await expect(panel).toContainText("Цялата фабрика");
    await expect(github).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator('[data-node="archestra"]')).toHaveAttribute("aria-pressed", "false");
    await panel.getByRole("button", { name: "Затвори" }).click();
    await expect(github).toBeFocused();
  });
}

test("a stopped MCP comes first, is red and is counted once; a new one appears by itself", async ({ page }) => {
  await login(page);
  const next = await scripted(page);
  await next((nodes) => [
    ...nodes.map((n) => (n.id === "archestra/mcp/vercel" ? { ...n, state: "blocked" as const, blockedReason: "Достъпът е изтекъл." } : n)),
    { ...nodes.find((n) => n.id === "archestra/mcp/github")!, id: "archestra/mcp/aaa-new", label: "Aaa нов", active: false },
  ], 30);
  const stopped = page.locator('.map-unit[data-node="archestra/mcp/vercel"]');
  await expect(stopped).toHaveAttribute("data-state", "blocked");
  await expect(stopped).toContainText("Има проблем");
  await expect(units(page).first()).toHaveAttribute("data-node", "archestra/mcp/vercel");
  await expect(page.getByRole("heading", { name: /MCP сървъри към Archestra/ })).toContainText("21, 1 спрян");
  await expect(page.locator('[data-node="archestra"]')).toContainText("1 проблем вътре"); // Researcher only
  await expect(page.locator('.map-unit[data-node="archestra/mcp/aaa-new"]')).toBeVisible();
});

test("connected systems have different colours, the others none, and only stopped ones are red", async ({ page }) => {
  await login(page);
  const seen = await page.locator(".map-node").evaluateAll((nodes) => nodes.map((n) => ({
    id: (n as HTMLElement).dataset.node!, state: (n as HTMLElement).dataset.state!, unit: n.classList.contains("map-unit"),
    wall: getComputedStyle(n.querySelector(".bld > .l, .bld > .c")!).fill, base: getComputedStyle(n.querySelector(".base .r")!).fill,
  })));
  const ok = seen.filter((n) => n.state === "ok" && !n.unit);
  expect(new Set(ok.map((n) => n.wall)).size).toBe(ok.length);
  expect(new Set(seen.filter((n) => n.state === "not_connected").map((n) => n.wall))).toEqual(new Set(["rgb(246, 248, 251)"]));
  expect(seen.filter((n) => n.state !== "blocked" && n.base === "rgb(196, 22, 42)")).toEqual([]);
});

test("movement: only for real events, once, and none at rest", async ({ page }) => {
  await page.addInitScript(() => {
    const w = window as unknown as { moves: string[] };
    w.moves = [];
    document.addEventListener("animationstart", (e) => {
      const node = (e.target as Element).closest<HTMLElement>("[data-node]")?.dataset.node;
      if (node) w.moves.push(`${e.animationName} ${node}`);
    });
  });
  const moves = () => page.evaluate(() => (window as unknown as { moves: string[] }).moves.splice(0).sort());
  await login(page);
  const next = await scripted(page);
  await page.waitForTimeout(2500);
  const quiet = (nodes: StatusView["nodes"]) => nodes.map((n) => ({ ...n, active: false }));
  await next(quiet, 30);
  await page.waitForTimeout(2200);
  await moves();

  await next(quiet, 60); // a new snapshot in which nothing happened
  await page.waitForTimeout(2200);
  expect(await moves()).toEqual([]);
  expect(await page.evaluate(() => document.getAnimations().filter((a) => a.playState === "running").length)).toBe(0);

  await next((nodes) => quiet(nodes).map((n) => (n.id === "archestra/mcp/github" ? { ...n, active: true } : n)), 90);
  await page.waitForTimeout(2200);
  expect(await moves()).toEqual(["hop archestra/mcp/github", "wave archestra/mcp/github"]);

  await next((nodes) => [
    ...quiet(nodes).map((n) => (n.id === "archestra/mcp/github" ? { ...n, state: "blocked" as const } : n)),
    { ...quiet(nodes).find((n) => n.id === "archestra/mcp/github")!, id: "archestra/mcp/aaa", label: "Aaa" },
  ], 120);
  await page.waitForTimeout(2200);
  expect(await moves()).toEqual(["arrive archestra/mcp/aaa", "wave archestra/mcp/github"]);

  await page.emulateMedia({ reducedMotion: "reduce" });
  await next((nodes) => nodes, 150);
  await page.waitForTimeout(800);
  expect(await moves()).toEqual([]);
});
