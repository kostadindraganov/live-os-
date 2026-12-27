import { expect, test } from "@playwright/test";
import { login } from "./helpers";

test("he makes an alarm quiet, it leaves the red count, waits in the list, and comes back when asked", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  const base = "http://localhost:3128"; // a server of its own, so that no other test sees the quiet alarm
  const at = new Date().toISOString();
  await page.request.post("http://localhost:3198/documents", { data: { "/status": { version: 1, generatedAt: at, links: [], nodes: [
    { id: "archestra", state: "ok", observedAt: at }, { id: "coolify", state: "blocked", observedAt: at, problemSince: at, blockedReason: "Една машина не отговаря." },
  ] } } });
  await login(page, base, "/?node=coolify");
  const part = page.locator("[data-remind]");
  await part.getByRole("button", { name: "Знам, напомни ми" }).click();
  await page.screenshot({ path: "test-results/shots/remind-375.png", fullPage: true });
  await part.getByRole("button", { name: "След 3 дни" }).click();
  await expect(part).toHaveAttribute("data-remind", "quiet");
  await expect(part).toContainText("Проблемът още стои");
  await expect(page.locator("[data-problems]")).toHaveText("1заглушени");
  await page.goto(`${base}/channels/diagnostics`);
  await page.locator('[data-trouble="snoozed"] summary').click();
  await page.locator('[data-trouble="snoozed"]').getByRole("link", { name: /Coolify/ }).click();
  await page.locator("[data-remind]").getByRole("button", { name: "Върни я сега" }).click();
  await expect(page.locator("[data-problems]")).toHaveText("1критична");
});
