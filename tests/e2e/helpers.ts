import { type Page, expect } from "@playwright/test";

export async function login(page: Page, base = "", path = "/") {
  await page.goto(base + path);
  await page.getByLabel("Парола", { exact: true }).fill(process.env.E2E_PASSWORD!);
  await page.getByRole("button", { name: "Влез" }).click();
  await expect(page.getByRole("button", { name: "Изход" })).toBeVisible();
}
