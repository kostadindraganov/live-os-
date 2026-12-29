import { expect, test, type Page } from "@playwright/test";
import type { StatusView } from "@/lib/contract";
import type { StorageView } from "@/lib/storage";
import { login } from "./helpers";

async function plant(page: Page, amend: (snapshot: StatusView) => StatusView) {
  const snapshot = await (await page.request.get("/api/status")).json() as StatusView;
  await page.unroute("**/api/status");
  await page.route("**/api/status", route => route.fulfill({ json: amend(snapshot) }));
  await page.evaluate(() => window.dispatchEvent(new Event("liveos:refresh")));
}

test("2D scope is readable independently of node kind or health; missing scope is not inferred", async ({ page }) => {
  await login(page);
  await plant(page, s => ({ ...s, nodes: s.nodes.map(n => n.id === "archestra/mcp/github"
    ? { ...n, state: "blocked", blockedReason: "Проба", scope: "org" }
    : n.id === "brain" ? { ...n, scope: "team" } : n) }));
  for (const width of [375, 1024, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    const git = page.locator('[data-node="archestra/mcp/github"]');
    await expect(git).toHaveAttribute("data-state", "blocked");
    await expect(git).toHaveAccessibleName(/GitHub.*Има проблем.*Обхват: Цялата фабрика/);
    await expect(git.locator('[data-scope="org"] > [aria-hidden]')).toBeVisible();
    await expect(page.locator('[data-node="brain"] [data-scope="team"] > [aria-hidden]')).toHaveText("Екип");
    await expect(page.locator('[data-node="ninerouter"] [data-scope=""]')).toHaveText("Обхват: няма данни");
    await expect(page.locator('[data-node="ninerouter"] [data-scope=""] > [aria-hidden]')).toHaveCount(0);
    for (const node of await page.locator(".map-node:visible").all()) {
      await expect(node.locator("[data-scope]")).toBeAttached();
    }
  }
});

test("Brain and Corpus describe catalogue coverage without inventing an access scope or colouring absence as a warning", async ({ page }) => {
  await login(page);
  await plant(page, s => ({ ...s, nodes: s.nodes.filter(n => n.parentId !== "brain").map(n => n.id === "brain" || n.id === "corpus"
    ? { ...n, scope: undefined, state: "ok", observedAt: s.serverNow, issues: 0, advisory: undefined,
        catalogueCoverage: n.id === "brain" ? "not-exposed" : "readable" } : n) }));
  const brain = page.locator('[data-node="brain"]'), corpus = page.locator('[data-node="corpus"]');
  for (const width of [375, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await expect(brain).toHaveAccessibleName(/Обхват: Основните данни се четат; каталогът не се предлага/);
    await expect(brain.getByText("Основни данни", { exact: true })).toBeVisible();
    await expect(brain.locator("[data-map-warning]")).toHaveCount(0);
    await expect(corpus).toHaveAccessibleName(/Обхват: Каталогът се чете/);
    await expect(corpus.getByText("Каталогът се чете", { exact: true })).toBeVisible();
  }
  const storage = await (await page.request.get("/api/storage?nodeId=brain")).json() as StorageView;
  await page.route("**/api/storage?nodeId=brain", route => route.fulfill({ json: { ...storage, groups: [], summary: {
    ...storage.summary, count: null, status: "ok", catalogueCoverage: "not-exposed", reason: "Каталогът не се предлага през тази връзка.",
  } } }));
  await brain.click();
  const panel = page.getByTestId("node-panel");
  await expect(panel).toContainText("Основните данни се четат; каталогът не се предлага");
  await expect(panel).toContainText("Каталог: не се предлага през тази връзка");
  await expect(panel.locator("[data-advisory]")).toHaveCount(0);
  await panel.getByRole("button", { name: "Затвори", exact: true }).click();
  await plant(page, s => ({ ...s, nodes: s.nodes.map(n => n.id === "corpus"
    ? { ...n, scope: undefined, state: "ok", observedAt: s.serverNow, advisory: "Каталогът не се чете." } : n) }));
  await expect(corpus.locator("[data-map-warning]")).toBeVisible();
  await expect(corpus).toHaveAccessibleName(/Частични данни.*Обхват: няма данни/);
});

test("a hidden blocked MCP is the missing one and is counted exactly once in diagnostics", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await login(page);
  const missing = "archestra/mcp/qa-hidden";
  await plant(page, s => {
    const template = s.nodes.find(n => n.id === "archestra/mcp/github")!;
    return { ...s, nodes: [
      ...s.nodes.filter(n => n.kind !== "mcp").map(n => n.state === "blocked" ? { ...n, state: "ok" as const, blockedReason: undefined } : n),
      ...Array.from({ length: 37 }, (_, index) => ({ ...template, id: `archestra/mcp/qa-${index}`, active: false })),
      { ...template, id: missing, label: "Скрит тестов MCP", mapHidden: true, state: "blocked", observedAt: s.serverNow, blockedReason: "Проверката не отговори." },
    ] };
  });
  await expect(page.locator("[data-mcp-counts]")).toContainText("На картата: 37 от 38 MCP");
  await expect(page.locator(".map-sign")).toContainText("общо: 38 · с проблем: 1", { useInnerText: true });
  await expect(page.locator("[data-mcp-excluded] summary")).toContainText("Скрит тестов MCP (скрит)");
  await page.locator("[data-mcp-excluded] summary").click();
  await expect(page.locator(`[data-excluded="${missing}"]`)).toContainText("скрито от настройките · с проблем");
  const chip = page.locator('header [data-problems="problem"]');
  await expect(chip).toHaveText(/1\s*проблем/);
  await chip.click();
  const blocked = page.locator('[data-trouble="blocked"]');
  await expect(blocked.getByRole("link")).toHaveCount(1);
  await expect(blocked.getByRole("link")).toHaveAttribute("href", `/?node=${encodeURIComponent(missing)}`);
  await expect(blocked).toContainText("Проверката не отговори.");
});

test("one parked node keeps its count attached to the Garage caption, not 9Router", async ({ page }) => {
  await login(page);
  await plant(page, s => ({ ...s, nodes: [...s.nodes, { ...s.nodes.find(n => n.id === "archestra/mcp/github")!,
    id: "qa/parked", label: "QA спрян", garageId: "qa/parked", power: "stopped", state: "stopped", active: false }] }));
  for (const width of [375, 768, 1024, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    const garage = page.getByRole("button", { name: "Гараж, спрени: 1" });
    const count = garage.locator("[data-garage-count]");
    await expect(count).toHaveText("спрени: 1");
    await expect(page.locator(".garage-pin")).not.toContainText(/от .* общо/);
    const caption = garage.getByText("Гараж", { exact: true });
    const [a, b] = await Promise.all([caption.boundingBox(), count.boundingBox()]);
    expect(a && b && b.y - (a.y + a.height)).toBeLessThanOrEqual(3);
    expect(a && b && b.y >= a.y).toBe(true);
    const router = page.locator('[data-node="ninerouter"]');
    await expect(router).not.toContainText("спрени: 1");
    if (width >= 640) {
      const [g, r, map] = await Promise.all([garage.boundingBox(), router.boundingBox(), page.locator(".map").boundingBox()]);
      expect(g && r && map ? Math.abs(g.x + g.width / 2 - r.x - r.width / 2) / map.width : 0).toBeGreaterThan(0.05);
    }
  }
  await page.getByRole("button", { name: "Гараж, спрени: 1" }).click();
  await expect(page.getByTestId("garage")).toContainText("QA спрян");
});

test("the actual 2D Archestra–OmniGraph path retains its endpoints and clears ops-scripts", async ({ page }) => {
  await login(page);
  for (const width of [375, 768, 1024, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    const p = page.locator('[data-link-id="archestra>omnigraph"]:visible .path-top');
    await expect(p).toBeAttached();
    const result = await p.evaluate((path: SVGPathElement) => {
      const rect = (q: string) => document.querySelector(q)!.getBoundingClientRect();
      const a = rect('[data-node="archestra"]'), b = rect('[data-node="omnigraph"]');
      const obstacles = ["ops-scripts", "corpus"].map(id => [id, rect(`[data-node="${id}"] .bld`)] as const);
      const length = path.getTotalLength(), matrix = path.getScreenCTM()!;
      const at = (fraction: number) => path.getPointAtLength(length * fraction).matrixTransform(matrix);
      const from = at(0), to = at(1);
      return {
        endpointError: Math.max(Math.abs(from.x - a.x - a.width / 2), Math.abs(from.y - a.y), Math.abs(to.x - b.x - b.width / 2), Math.abs(to.y - b.y)),
        crossings: obstacles.filter(([, box]) => Array.from({ length: 201 }, (_, i) => at(i / 200)).some(v =>
          v.x > box.left - 2 && v.x < box.right + 2 && v.y > box.top - 2 && v.y < box.bottom + 2)).map(([id]) => id),
      };
    });
    expect(result.endpointError, `${width}px`).toBeLessThan(2);
    expect(result.crossings, `${width}px`).toEqual([]);
  }
});


test("Coolify uses the same problem and warning labels in the map and details", async ({ page }) => {
  await login(page);
  const item = page.locator('[data-node="coolify"]');
  const panel = page.getByTestId("node-panel");
  await plant(page, s => ({ ...s, nodes: s.nodes.map(n => n.id === "coolify"
    ? { ...n, state: "blocked", blockedReason: "Нужна е поправка по сигурността.", issues: 2, advisory: undefined } : n) }));
  await expect(item).toContainText("Има проблем");
  await expect(item.locator("[data-map-warning]")).toHaveCount(0);
  await item.click();
  await expect(panel).toContainText("Има проблем");
  await plant(page, s => ({ ...s, nodes: s.nodes.map(n => n.id === "coolify"
    ? { ...n, state: "ok", blockedReason: undefined, issues: 1, advisory: "Непълна справка." } : n) }));
  await expect(item).toContainText("С предупреждение");
  await expect(panel.locator("[data-advisory]")).toContainText("С предупреждение");
  await expect(panel).not.toContainText("Има проблем");
});
