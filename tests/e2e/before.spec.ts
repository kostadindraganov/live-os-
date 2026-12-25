import { expect, test } from "@playwright/test";
import { login } from "./helpers";

test("a red part shows what changed just before, and calls it a coincidence in time", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await login(page, "", "/?node=archestra%2Fagent%2Fresearcher");
  const part = page.locator("[data-before]");
  await expect(part.locator("[data-turn]")).toHaveCount(2);
  await expect(part.locator("[data-turn]").first()).toContainText(/Променени настройки.*11 мин преди проблема/);
  await expect(part).toContainText("Не е доказано, че това е причината");
  await page.screenshot({ path: "test-results/shots/before-375.png", fullPage: true });
  await page.goto("/?node=ops-scripts%2Fscript%2Frelease-check");
  await expect(page.locator("[data-before]")).toContainText("не следим версии, рестарти и настройки");
  await page.goto("/?node=register");
  await expect(page.getByTestId("node-panel")).toBeVisible();
  await expect(page.locator("[data-before]")).toHaveCount(0);
});
