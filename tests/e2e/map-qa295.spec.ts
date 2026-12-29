import { expect, test, type Page } from "@playwright/test";
import type { StatusView } from "@/lib/contract";
import { login, openProfile } from "./helpers";

async function plant(page: Page, amend: (snapshot: StatusView) => StatusView) {
  const snapshot = await (await page.request.get("/api/status")).json() as StatusView;
  await page.route("**/api/status", route => route.fulfill({ json: amend(snapshot) }));
  await page.evaluate(() => window.dispatchEvent(new Event("liveos:refresh")));
}

test("Табло switch persists across closing the profile menu and reloading", async ({ page }) => {
  await login(page);
  await openProfile(page);
  const tablo = page.getByRole("button", { name: "Табло", exact: true });
  const karta = page.getByRole("button", { name: "Карта", exact: true });
  await expect(karta).toHaveAttribute("aria-pressed", "true");
  await tablo.click();
  await expect(tablo).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByText("Обновява се на всеки")).toBeVisible();
  await page.keyboard.press("Escape");
  await openProfile(page);
  await expect(page.getByRole("button", { name: "Табло", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByText("Обновява се на всеки")).toBeVisible();
  await page.reload();
  await openProfile(page);
  await expect(page.getByRole("button", { name: "Табло", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByText("Обновява се на всеки")).toBeVisible();
  await page.getByRole("button", { name: "Карта", exact: true }).click();
  await expect(page.getByTestId("map-settings")).toBeVisible();
});

test("MCP tool count 145 is fully readable on the collapsed map without clipping", async ({ page }) => {
  await login(page);
  await plant(page, s => ({
    ...s,
    nodes: s.nodes.map(n => n.id === "archestra/mcp/github" ? { ...n, toolsCount: 145, state: "ok" } : n),
  }));
  for (const width of [375, 640, 1024, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    const count = page.locator('.map-unit[data-node="archestra/mcp/github"] [data-tools="145"] .num');
    await expect(count).toBeVisible();
    await expect(count).toHaveText("145");
    const clipped = await count.evaluate(el => {
      const facts = el.closest(".map-unit-facts") as HTMLElement | null;
      return {
        numOverflow: el.scrollWidth > el.clientWidth + 1,
        factsOverflow: facts ? facts.scrollWidth > facts.clientWidth + 1 : false,
        factsLineClamp: facts ? getComputedStyle(facts).webkitLineClamp : null,
      };
    });
    expect(clipped, `${width}px`).toEqual({ numOverflow: false, factsOverflow: false, factsLineClamp: "none" });
  }
});

test("hidden unknown factory is labelled hidden rather than unknown on systems list", async ({ page }) => {
  await login(page);
  await plant(page, s => ({
    ...s,
    nodes: [
      ...s.nodes,
      {
        id: "factory/marshal",
        parentId: null,
        label: "Kokimoto Factory",
        kind: "system",
        factory: "marshal",
        state: "ok",
        observedAt: new Date(Date.parse(s.serverNow) - 10 * 60_000).toISOString(),
        issues: 0,
        active: false,
        mapHidden: true,
      },
    ],
  }));
  await page.getByRole("link", { name: "Списък" }).first().click();
  await page.getByLabel("Филтър на системите").selectOption("hidden");
  const row = page.getByRole("link", { name: /Kokimoto Factory/ });
  await expect(row).toBeVisible();
  await expect(row).toContainText("Скрито от картата");
  await expect(row).not.toContainText("Неизвестно");
});
