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
      // The lines are quiet too: a stream on one of them also moves the building at its end.
      ...body, nodes: change(structuredClone(body.nodes)), links: body.links.map((l) => ({ ...l, active: false })),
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

test("the MCP count explains a parked server separately from hidden settings", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await login(page);
  const change = await scripted(page);
  await change((nodes) => {
    const template = nodes.find((n) => n.kind === "mcp")!;
    return [...nodes, ...Array.from({ length: 5 }, (_, i) => ({ ...template, id: `extra-${i}` })),
      { ...template, id: "parked", label: "ARTEX", state: "stopped", garageId: "parked" }];
  }, 1);
  await expect(page.locator(".map-sign")).toContainText("показани: 9 · общо: 26 · в гаража: ARTEX", { useInnerText: true });
  await expect(page.locator("#garage-open")).toHaveAccessibleName("Гараж, спрени: 1");
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(page.locator(".map-sign")).toContainText("показани: 16 · общо: 26", { useInnerText: true });
  await expect(page.locator("[data-mcp-counts]")).toContainText("На картата: 25 от 26 MCP");
  await page.getByRole("button", { name: "Покажи всички 25 MCP сървъра" }).click();
  await expect(units(page)).toHaveCount(25);
  const labels = units(page).locator(".mcp-name");
  expect(await labels.evaluateAll(all => all.filter(n => n.scrollHeight > n.clientHeight + 1).map(n => n.textContent))).toEqual([]);
  await expect(page.locator(".map-sign")).toContainText("показани: 25 · общо: 26", { useInnerText: true });
  await page.getByRole("button", { name: "Покажи по-малко MCP сървъри" }).click();
  await page.setViewportSize({ width: 375, height: 812 });
  await change((nodes) => nodes.map((n) => n.id === "archestra/mcp/github" ? { ...n, mapHidden: true } : n), 2);
  await expect(page.locator(".map-sign")).toContainText("показани: 9 · общо: 20 · скрити: 1", { useInnerText: true });
});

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

/** Names, statuses, the sign and the fold button that cover each other, and anything lying over the button. */
const covered = (page: Page) => page.evaluate(() => {
  const visible = (e: Element) => e.checkVisibility();
  const button = [...document.querySelectorAll("button[aria-expanded]")].find((b) => /MCP сървър/.test(b.textContent!))!;
  const list = [
    ...[...document.querySelectorAll(".map-node")].filter(visible).flatMap((n) =>
      [...n.querySelectorAll(":scope > .map-label")].map((l) => ({ id: (n as HTMLElement).dataset.node!, r: l.getBoundingClientRect() }))),
    { id: "the sign", r: document.querySelector(".map-sign")!.getBoundingClientRect() },
    { id: "the button", r: button.getBoundingClientRect() },
  ];
  const pairs = list.flatMap((a, i) => list.slice(i + 1)
    .filter((b) => a.id !== b.id && a.r.x < b.r.right && b.r.x < a.r.right && a.r.y < b.r.bottom && b.r.y < a.r.bottom)
    .map((b) => `${a.id} / ${b.id}`));
  button.scrollIntoView({ block: "center" });
  const r = button.getBoundingClientRect();
  // Inside the round corners, which are not part of the button.
  const over = [0.08, 0.25, 0.5, 0.75, 0.92].flatMap((x) => [0.05, 0.5, 0.95].map((y) => document.elementFromPoint(r.x + r.width * x, r.y + r.height * y)))
    .filter((e) => !button.contains(e)).map((e) => `over the button: ${(e?.closest(".map-node") as HTMLElement | null)?.dataset.node ?? e?.tagName}`);
  return [...pairs, ...over];
});

// 640 to 668 px: the wide map at its smallest. 1048 and 1050 px: the same, beside the panel.
for (const width of [320, 375, 639, 640, 656, 668, 768, 1024, 1048, 1050, 1280, 1440]) {
  test(`${width}px: the fold button folds, and no name, status or sign covers another`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await login(page);
    await page.waitForLoadState("networkidle");
    const next = await scripted(page);
    const few = width < 640 ? 9 : 16;
    const more = page.getByRole("button", { name: /^Покажи всички/ });
    const less = page.getByRole("button", { name: "Покажи по-малко MCP сървъри" });
    const round = async (kind: string) => {
      await expect(units(page)).toHaveCount(few);
      expect(await covered(page), `${kind}, folded`).toEqual([]);
      for (const place of [0.05, 0.5, 0.95]) {
        for (const [button, count] of [[more, 20], [less, few]] as const) {
          // A real press of the mouse at that place, whatever lies there.
          await button.evaluate((e) => e.scrollIntoView({ block: "center" })); // clear of the bar at the bottom of a phone
          const box = (await button.boundingBox())!;
          await page.mouse.click(box.x + box.width * place, box.y + box.height * (place === 0.5 ? 0.5 : 0.15));
          await expect(units(page), `${kind}, pressed at ${place}`).toHaveCount(count);
          await expect(page.getByTestId("node-panel")).toHaveCount(0);
          if (place === 0.5) expect(await covered(page), `${kind}, ${count} shown`).toEqual([]);
        }
      }
      const small = await page.locator(".map-label:visible, .map-sign:visible").evaluateAll((all) => all.filter((e) => parseFloat(getComputedStyle(e).fontSize) < 16).length);
      expect(small).toBe(0);
      expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBe(0);
    };
    await round("usual names");
    if ([640, 1048].includes(width)) await page.screenshot({ path: `test-results/shots/mcp-overlap-${width}.png`, fullPage: true });
    // The worst case: every MCP name and every status takes two lines.
    await next((nodes) => nodes.map((n) => ({
      ...n, ...(n.kind === "mcp" ? { label: `${n.label} за цялата фабрика и още` } : {}),
      ...(n.observedAt ? { observedAt: new Date(Date.parse(n.observedAt) - 40 * 60_000).toISOString() } : {}),
    })), 30);
    await expect(page.locator('.map-unit[data-node="archestra/mcp/github"]')).toContainText("за цялата фабрика и още");
    await round("long names, old data");
  });
}

test("a blocked MCP stays in its slot, is counted once and a new one appears by itself", async ({ page }) => {
  await login(page);
  await page.getByRole("button", { name: "Покажи всички 20 MCP сървъра" }).click();
  const next = await scripted(page);
  const stopped = page.locator('.map-unit[data-node="archestra/mcp/vercel"]');
  const spot = () => stopped.evaluate(el => [el.getAttribute("style"), getComputedStyle(el).left]);
  const before = await spot();
  await next(nodes => nodes.map(n => n.id === "archestra/mcp/vercel" ? { ...n, state: "blocked", blockedReason: "Достъпът е изтекъл." } : n), 15);
  await expect(stopped).toHaveAttribute("data-state", "blocked");
  expect(await spot()).toEqual(before);
  await next((nodes) => [
    ...nodes.map((n) => (n.id === "archestra/mcp/vercel" ? { ...n, state: "blocked" as const, blockedReason: "Достъпът е изтекъл." } : n)),
    { ...nodes.find((n) => n.id === "archestra/mcp/github")!, id: "archestra/mcp/aaa-new", label: "Aaa нов", active: false },
  ], 30);
  await expect(stopped).toHaveAttribute("data-state", "blocked");
  await expect(stopped).toContainText("Има проблем");
  await expect(page.getByRole("heading", { name: /MCP сървъри към Archestra/ })).toContainText("показани: 21 · общо: 21 · с проблем: 1", { useInnerText: true });
  await expect(page.locator('[data-node="archestra"]')).toContainText("1 проблем вътре"); // Researcher only
  await expect(page.locator('.map-unit[data-node="archestra/mcp/aaa-new"]')).toBeVisible();
  await next(nodes => nodes.map(n => n.id === "archestra/mcp/github" ? { ...n, label: "ARTEX", garageId: n.id, state: "stopped" } : n), 60);
  await expect(page.locator(".map-sign")).toContainText("показани: 19 · общо: 20", { useInnerText: true });
  await expect(page.locator("[data-mcp-excluded] summary")).toContainText("ARTEX (в гаража)");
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
