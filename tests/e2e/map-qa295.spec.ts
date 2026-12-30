import { expect, test } from "@playwright/test";
import type { StatusView } from "@/lib/contract";
import { login, openProfile } from "./helpers";

test("the chosen settings view stays after a reload", async ({ page }) => {
  await login(page);
  await openProfile(page);
  const view = (name: string) => page.getByRole("button", { name, exact: true });
  await expect(view("Карта")).toHaveAttribute("aria-pressed", "true");
  await view("Табло").click();
  await expect(page.getByText("Обновява се на всеки")).toBeVisible();
  await expect(page.getByTestId("map-settings")).toHaveCount(0);
  await page.reload();
  await openProfile(page);
  await expect(view("Табло")).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByText("Обновява се на всеки")).toBeVisible();
  await view("Карта").click();
  await page.reload();
  await openProfile(page);
  await expect(page.getByTestId("map-settings")).toBeVisible();
});

test("a three-digit MCP tool count is never cut on the map, also with larger browser text", async ({ page }) => {
  await login(page);
  const body = (await (await page.request.get("/api/status")).json()) as StatusView;
  await page.route("**/api/status*", (route) => route.fulfill({
    json: { ...body, nodes: body.nodes.map((n) => (n.id === "archestra/mcp/github" ? { ...n, toolsCount: 145 } : n)) },
  }));
  // The first screen is drawn by the server: ask once more, so the planted count arrives.
  await openProfile(page);
  await page.getByRole("button", { name: /Обнови сега/ }).click();
  await page.keyboard.press("Escape");
  const count = page.locator('.map-unit[data-node="archestra/mcp/github"] [data-tools="145"] .num');
  // The larger default fonts are the browser's text-size setting: the text grows, the map's cells do not.
  for (const font of [16, 20, 24]) for (const width of [320, 375, 640, 1024, 1440]) {
    const at = `${width}px, font ${font}px`;
    await page.setViewportSize({ width, height: 900 });
    await page.evaluate((size) => { document.documentElement.style.fontSize = `${size}px`; }, font);
    await expect(count, at).toHaveText("145");
    expect(await count.evaluate((num) => {
      const range = document.createRange();
      range.selectNodeContents(num);
      const caption = num.closest(".map-label")!;
      const box = num.getBoundingClientRect();
      const frame = caption.getBoundingClientRect();
      const clipped = getComputedStyle(caption).overflow !== "visible" &&
        (box.left < frame.left - 1 || box.right > frame.right + 1 || box.bottom > frame.bottom + 1);
      return { lines: range.getClientRects().length, clipped };
    }), at).toEqual({ lines: 1, clipped: false });
  }
});
