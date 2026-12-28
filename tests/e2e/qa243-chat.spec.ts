import { expect, test } from "@playwright/test";
import { login } from "./helpers";

for (const [width, height] of [[320, 680], [375, 812], [768, 1024], [1024, 850], [1440, 900], [1920, 900]] as const) {
  test(`${width}px: chat stays clear of the map and open node details`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await login(page);
    const map = page.locator(".map-stage");
    const launcher = page.locator("[data-chat-launcher]");
    const node = page.locator('[data-node="brain"]');
    const panel = page.getByTestId("node-panel");

    await node.click();
    await expect(panel).toBeVisible();
    await expect(map).toHaveAttribute("data-map-folded", "true");
    await expect(launcher).toBeVisible();

    if (width < 1024) {
      await expect(map).toBeHidden();
      // The document is the scroller: the launcher belongs after, not over, the detail.
      await expect.poll(async () => {
        const [button, detail] = await Promise.all([launcher.boundingBox(), panel.boundingBox()]);
        return button !== null && detail !== null && button.y >= detail.y + detail.height;
      }).toBe(true);
    } else {
      await expect(map).toBeVisible();
      // Check horizontal lanes rather than just the current scroll position: the map is sticky.
      await expect.poll(async () => {
        const [button, stage, detail] = await Promise.all([launcher.boundingBox(), map.boundingBox(), panel.boundingBox()]);
        return button !== null && stage !== null && detail !== null &&
          button.x >= stage.x + stage.width && button.x + button.width <= detail.x;
      }).toBe(true);
    }

    await launcher.click();
    const chat = page.locator("[data-chat-panel]");
    await expect(chat).toBeVisible();
    await expect(launcher).toHaveAttribute("aria-expanded", "true");
    await chat.getByRole("button", { name: "Затвори чата" }).click();
    await expect(chat).toBeHidden();
    await expect(launcher).toHaveAttribute("aria-expanded", "false");
    await expect(panel).toBeVisible();

    await panel.getByRole("button", { name: "Затвори", exact: true }).click();
    await expect(panel).toHaveCount(0);
    await expect(map).toBeVisible();
    await expect(launcher).toBeVisible();
  });
}
