import { type Page, expect } from "@playwright/test";

export async function login(page: Page, base = "", path = "/") {
  await page.goto(base + path);
  await page.getByLabel("Парола", { exact: true }).fill(process.env.E2E_PASSWORD!);
  await page.getByRole("button", { name: "Влез" }).click();
  await expect(page.getByRole("button", { name: "Профил" })).toBeVisible();
  // The header is server rendered. Wait for hydration before advancing a simulated polling clock.
  if (path === "/") await expect(page.locator(".map")).toHaveAttribute("aria-busy", "false");
}

/** "Изход" is the last row of the profile menu. A press before the scripts run does nothing, so it is repeated. */
export async function openProfile(page: Page) {
  const button = page.getByRole("button", { name: "Профил" });
  await expect(async () => {
    if ((await button.getAttribute("aria-expanded")) !== "true") await button.click();
    await expect(page.getByRole("group", { name: "Профил и настройки" })).toBeVisible({ timeout: 500 });
  }).toPass();
}

export async function logout(page: Page) {
  await openProfile(page);
  await page.getByRole("button", { name: "Изход" }).click();
}
