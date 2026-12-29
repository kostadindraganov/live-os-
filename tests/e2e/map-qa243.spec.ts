import { expect, test, type Page } from "@playwright/test";
import type { StatusView } from "@/lib/contract";
import { login } from "./helpers";

async function plant(page: Page, amend: (snapshot: StatusView) => StatusView) {
  const snapshot = await (await page.request.get("/api/status")).json() as StatusView;
  await page.route("**/api/status", route => route.fulfill({ json: amend(snapshot) }));
  await page.evaluate(() => window.dispatchEvent(new Event("liveos:refresh")));
}

test("2D scope distinguishes unreported pillar scope from real scope and from service health", async ({ page }) => {
  await login(page);
  await plant(page, s => ({ ...s, nodes: s.nodes.filter(n => n.parentId !== "brain").map(n => n.id === "archestra/mcp/github"
    ? { ...n, state: "blocked", blockedReason: "Проба", scope: "org" }
    : n.id === "omnigraph" ? { ...n, scope: "team" }
    : n.id === "brain" || n.id === "corpus" ? { ...n, scope: undefined, advisory: undefined, issues: 0 }
    : n.id === "archestra/mcp/baalda" ? { ...n, scope: undefined } : n) }));
  for (const width of [375, 1024, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    const git = page.locator('[data-node="archestra/mcp/github"]');
    await expect(git).toHaveAttribute("data-state", "blocked");
    await expect(git).toHaveAccessibleName(/GitHub.*Има проблем.*Обхват: Цялата фабрика/);
    await expect(git.locator('[data-scope="org"] > [aria-hidden]')).toBeVisible();
    await expect(page.locator('[data-node="omnigraph"] [data-scope="team"] > [aria-hidden]')).toHaveText("Екип");
    await expect(page.locator('[data-node="brain"]')).toHaveAttribute("data-state", "ok");
    await expect(page.locator('[data-node="brain"] [data-map-warning]')).toHaveCount(0);
    await expect(page.locator('[data-node="corpus"]')).toHaveAttribute("data-state", "unknown");
    for (const id of ["brain", "corpus", "ninerouter"]) {
      const node = page.locator(`[data-node="${id}"]`);
      await expect(node).toHaveAccessibleName(/Обхват: не се отчита за тази система/);
      await expect(node.locator('[data-scope=""] > [aria-hidden]')).toHaveCount(0);
    }
    await expect(page.locator('[data-node="archestra/mcp/baalda"] [data-scope=""]')).toHaveText("Обхват: няма данни");
  }
});

for (const hidden of [true, false]) {
  test(`37 of 38 MCP: ${hidden ? "a hidden fault is still counted" : "a parked MCP is not a fault"}`, async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await login(page);
    const outside = "archestra/mcp/qa-outside";
    const problem = hidden ? outside : "coolify";
    const reason = "Проверката не отговори.";
    await plant(page, s => {
      const template = s.nodes.find(n => n.id === "archestra/mcp/github")!;
      const nodes = s.nodes.filter(n => n.kind !== "mcp").map(n => n.id === problem
        ? { ...n, state: "blocked" as const, observedAt: s.serverNow, blockedReason: reason }
        : n.state === "blocked" ? { ...n, state: "ok" as const, blockedReason: undefined } : n);
      return { ...s, nodes: [
        ...nodes, ...Array.from({ length: 37 }, (_, i) => ({ ...template, id: `archestra/mcp/qa-${i}`, active: false })),
        { ...template, id: outside, label: "Тестов MCP", active: false, observedAt: s.serverNow,
          ...(hidden ? { mapHidden: true as const, state: "blocked" as const, blockedReason: reason }
            : { garageId: outside, state: "stopped" as const, power: "stopped" as const }) },
      ] };
    });
    await expect(page.locator("[data-mcp-counts]")).toContainText("На картата: 37 от 38 MCP");
    const sign = page.locator(".map-sign");
    if (hidden) await expect(sign).toContainText("общо: 38 · с проблем: 1", { useInnerText: true });
    else await expect(sign).not.toContainText("с проблем");
    const excluded = page.locator("[data-mcp-excluded] summary");
    await expect(excluded).toContainText(hidden ? "Тестов MCP (скрит) · с проблем: 1" : "Тестов MCP (в гаража)");
    await excluded.click();
    await expect(page.locator(`[data-excluded="${outside}"]`)).toContainText(hidden ? "скрито от настройките · с проблем" : "в гаража");
    const chip = page.locator('header [data-problems="problem"]');
    await expect(chip).toHaveText(/1\s*проблем/);
    await chip.click();
    const blocked = page.locator('[data-trouble="blocked"]');
    await expect(blocked.getByRole("link")).toHaveCount(1);
    await expect(blocked.getByRole("link")).toHaveAttribute("href", `/?node=${encodeURIComponent(problem)}`);
    await expect(blocked).toContainText(reason);
  });
}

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
