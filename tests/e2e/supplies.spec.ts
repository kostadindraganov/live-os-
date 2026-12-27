import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { login } from "./helpers";

for (const [width, height] of [[375, 812], [1440, 900]] as const) {
  test(`${width}px: the nearest end is one line, the panel says the date and the source, and names what is not read`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await login(page);
    const line = page.locator("#supplies-open");
    await line.scrollIntoViewIfNeeded();
    await expect(line).toContainText("Примерен бонус");
    await expect(line).toContainText("Остават 8 дни");
    await line.click();
    const panel = page.getByTestId("supplies");
    await expect(panel.getByRole("heading", { name: "Срокове и запаси" })).toBeFocused();
    await expect(panel.locator("[data-supply]")).toHaveCount(4);
    const chat = page.locator("[data-chat-launcher]");
    await expect(chat).toBeVisible();
    const clear = async () => {
      const c = (await chat.boundingBox())!, p = (await panel.boundingBox())!;
      return width < 1024 ? c.y >= p.y + p.height : c.x + c.width <= p.x;
    };
    await expect.poll(clear).toBe(true);
    // The mock still sends a certificate row; Kostadin does not want it shown.
    await expect(panel).not.toContainText("example.invalid");
    await expect(panel.locator('[data-tone="soon"]')).toHaveCount(2);
    await expect(panel.locator('[data-supply="quota/two"]')).toContainText("Последно известно 151 млн.");
    await expect(panel.locator("[data-missing]")).toHaveAttribute("data-missing", "subscription");
    await expect(panel.getByText("Източник")).toHaveCount(4);
    await expect(panel.getByText("Източник").first()).toBeHidden();
    await panel.locator('[data-supply="bonus/sample"] summary').click();
    await expect(panel.locator('[data-supply="bonus/sample"]')).toContainText("Примерна проверка");
    await expect.poll(clear).toBe(true);
    await expect(panel.locator('[data-supply="bonus/sample"]')).toContainText(/Проверено.*преди 4\d мин/);
    const { violations } = await new AxeBuilder({ page }).analyze();
    expect(violations.map((v) => `${v.id}: ${v.nodes[0]?.html}`)).toEqual([]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBe(0);
    await page.screenshot({ path: `test-results/shots/supplies-${width}.png`, fullPage: true });
    await page.keyboard.press("Escape");
    await expect(panel).toHaveCount(0);
    await expect(line).toBeFocused();
  });
}

test("an older collector is said plainly, and nothing is called fine", async ({ page }) => {
  await login(page, "http://localhost:3105");
  await page.locator("#supplies-open").scrollIntoViewIfNeeded();
  await expect(page.locator("#supplies-open")).toContainText("Не се чете");
  await page.locator("#supplies-open").click();
  await expect(page.getByTestId("supplies")).toContainText("Трябва новата му версия");
  await expect(page.getByTestId("supplies")).not.toContainText("не изтича");
});
