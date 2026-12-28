import { expect, test } from "@playwright/test";
import type { StatusView } from "@/lib/contract";
import { login } from "./helpers";

test("Archestra connections answer while the partial Brain or OmniGraph catalogue stays flagged", async ({ page }) => {
  await login(page);
  const status = await (await page.request.get("/api/status")).json() as StatusView;
  const partial: StatusView = { ...status, nodes: status.nodes.map(n =>
    n.id === "brain" || n.id === "omnigraph"
      ? { ...n, state: "ok", active: n.id === "brain", advisory: "Отговаря частично: данните не са пълни." }
      : n) };
  await page.route("**/api/status", route => route.fulfill({ json: partial }));
  await page.evaluate(() => window.dispatchEvent(new Event("liveos:refresh")));
  // The service answers, so the caption says so. The warning icon keeps the partial catalogue visible.
  await expect(page.locator('[data-node="brain"]')).toContainText("Отговаря");
  await expect(page.locator('[data-node="brain"]')).not.toContainText("Частични данни");
  await expect(page.locator('[data-node="omnigraph"]')).toContainText("Отговаря");
  await expect(page.locator('[data-node="omnigraph"]')).not.toContainText("Частични данни");
  await expect(page.locator('[data-node="brain"] [data-map-warning]')).toBeVisible();
  await expect(page.locator('[data-node="omnigraph"] [data-map-warning]')).toBeVisible();
  await page.locator('[data-node="archestra"]').click();
  const panel = page.getByTestId("node-panel");
  for (const name of ["Brain", "OmniGraph"]) {
    const link = panel.getByRole("button", { name: new RegExp(`^${name}\\s*,`) });
    await expect(link.locator("span").filter({ hasText: "Отговаря · частичен каталог" })).toBeVisible();
    await expect(link.locator("svg.lucide-triangle-alert")).toHaveCount(1);
    await expect(link.locator("svg.lucide-circle-check")).toHaveCount(0);
    await link.click();
    await expect(panel.getByRole("heading", { name, exact: true })).toBeVisible();
    await expect(panel.locator("[data-advisory]")).toContainText("Отговаря");
    await expect(panel.locator("[data-advisory]")).toContainText("данните не са пълни");
    await expect(panel.locator("[data-advisory]")).not.toContainText("Частични данни");
    await page.locator('[data-node="archestra"]').click();
  }
});

test("connected status respects recovery and stopped state over an old advisory", async ({ page }) => {
  await login(page);
  const status = await (await page.request.get("/api/status")).json() as StatusView;
  const next: StatusView = { ...status, nodes: status.nodes.map(n => n.id === "brain"
    ? { ...n, state: "stopped", active: false, advisory: "стара бележка" }
    : n.id === "omnigraph" ? { ...n, state: "ok", active: false, advisory: undefined } : n) };
  await page.route("**/api/status", route => route.fulfill({ json: next }));
  await page.evaluate(() => window.dispatchEvent(new Event("liveos:refresh")));
  await expect(page.locator('[data-node="brain"]')).toHaveAttribute("data-state", "stopped");
  await page.locator('[data-node="archestra"]').click();
  const panel = page.getByTestId("node-panel");
  const brain = panel.getByRole("button", { name: /^Brain\s*,/ });
  const omni = panel.getByRole("button", { name: /^OmniGraph\s*,/ });
  await expect(brain).toHaveAccessibleName(/Спряно/);
  await expect(brain.locator("svg.lucide-circle-pause")).toHaveCount(1);
  await expect(brain.locator("svg.lucide-triangle-alert")).toHaveCount(0);
  await expect(omni).toHaveAccessibleName(/Изправно/);
  await expect(omni.locator("svg.lucide-circle-check")).toHaveCount(1);
  await expect(omni.locator("svg.lucide-triangle-alert")).toHaveCount(0);
});
