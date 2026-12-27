import { expect, test } from "@playwright/test";
import { login } from "./helpers";

test("each system answers \"can I go back\", with the details behind a tap", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await login(page, "", "/?node=brain");
  const way = page.locator("[data-way]");
  await expect(way).toContainText("Връщането е изпробвано само преди последния архив");
  await expect(way).toHaveAttribute("data-way", "untested");
  await way.locator("summary").click();
  await expect(way).toContainText("Архив на машина");
  await expect(way).toContainText("Видян в отчета");
  await expect(way).toContainText("а не кога е изпробвано връщане");
  await expect(way).toContainText("8,4 GB");
  await page.screenshot({ path: "test-results/shots/backups-375.png", fullPage: true });
  for (const [id, answer] of [["register", "untested"], ["corpus", "none"], ["coolify", "unknown"]]) {
    await page.goto(`/?node=${id}`);
    await expect(page.locator("[data-way]")).toHaveAttribute("data-way", answer!);
    if (id === "register") await expect(way.locator("summary")).toContainText("Последното копие е на поне 24 часа");
  }
});
