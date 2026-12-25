import { type Page, expect, test } from "@playwright/test";
import { login } from "./helpers";

/**
 * What is painted on top. The relief of the map lets presses through, so an ordinary press lands on a button that is
 * half hidden under it, and no other test notices. Here every drawing catches the point, as the eye does.
 */
const hidden = (page: Page, selector: string) => page.evaluate((query) => {
  const drawings = [...document.querySelectorAll<SVGElement>(".map svg, [data-testid=map3d] svg, [data-testid=map3d] canvas")];
  for (const d of drawings) d.style.pointerEvents = "auto";
  const found = [...document.querySelectorAll<HTMLElement>(query)].filter((e) => e.checkVisibility({ visibilityProperty: true })).flatMap((e) => {
    e.scrollIntoView({ block: "center" });
    const r = e.getBoundingClientRect();
    const say = (what: string) => `${(e.textContent || e.tagName).trim().slice(0, 40)}: ${what}`;
    if (r.left < 0 || r.right > innerWidth) return [say("outside the screen")];
    // Across and down through the middle, so that round corners do not count.
    const points = [0.04, 0.2, 0.35, 0.5, 0.65, 0.8, 0.96];
    return [...points.map((x) => [x, 0.5]), ...points.map((y) => [0.5, y])].map(([x, y]) => document.elementFromPoint(r.x + r.width * x!, r.y + r.height * y!))
      .filter((top) => !e.contains(top)).slice(0, 1).map((top) => say(`under ${top?.closest("[class]")?.tagName}.${top?.closest("[class]")?.getAttribute("class")?.slice(0, 40)}`));
  });
  for (const d of drawings) d.style.pointerEvents = "";
  scrollTo(0, 0);
  return found;
}, selector);

const AROUND = "header > div, main > p, [data-map-switch], [data-problems], button[aria-expanded], .map-stage a, .map-stage ul[aria-label], [data-critical], [data-critical] a";

for (const width of [320, 375, 393, 430, 768, 1024, 1440]) {
  test(`${width}px: nothing around the map is under its relief, in 2D and in 3D`, async ({ page }) => {
    await page.setViewportSize({ width, height: 852 });
    await login(page);
    expect(await hidden(page, AROUND)).toEqual([]);
    await page.screenshot({ path: `test-results/shots/layers-${width}.png` });
    const change = page.locator("[data-map-switch]");
    await change.click();
    await expect(change).toHaveText(/Към 2D карта|Повтори 3D/, { timeout: 20_000 });
    expect(await hidden(page, AROUND)).toEqual([]);
    await page.screenshot({ path: `test-results/shots/layers-3d-${width}.png` });
  });

  test(`${width}px: what floats keeps to its own place, also with one more button`, async ({ page }) => {
    await page.setViewportSize({ width, height: 852 });
    await login(page);
    // An open menu lies over the round button, and never under it.
    const more = page.getByRole("button", { name: "Още" });
    for (const [button, rows] of [[more, "nav ul ul a"], [page.getByRole("button", { name: "Профил" }), "#profile-menu button, #profile-menu label"]] as const) {
      if (!(await button.isVisible())) continue;
      await button.click();
      await expect(page.locator(rows).last()).toBeVisible();
      const under = await page.locator(rows).evaluateAll((all) => all.filter((e) => {
        const r = e.getBoundingClientRect();
        return [0.1, 0.5, 0.9].some((x) => !e.contains(document.elementFromPoint(r.x + r.width * x, r.y + r.height / 2)));
      }).map((e) => e.textContent));
      expect(under).toEqual([]);
      await page.keyboard.press("Escape");
    }
    // The next round button, before it exists.
    await page.locator("[data-float-stack]").evaluate((stack) => {
      const next = stack.firstElementChild!.cloneNode(true) as HTMLElement;
      next.id = "next-button";
      stack.append(next);
    });
    const clashes = () => page.evaluate(() => {
      const nav = document.querySelector("nav")!;
      const list = [...document.querySelectorAll("[data-float-stack] > *"), ...(getComputedStyle(nav).position === "fixed" ? [nav] : []), document.querySelector("header")!]
        .map((e) => ({ name: e.id || e.tagName, r: e.getBoundingClientRect() }));
      return list.flatMap((a, i) => [
        ...(a.r.left < 0 || a.r.right > innerWidth || a.r.bottom > innerHeight ? [`${a.name} outside`] : []),
        ...list.slice(i + 1).filter((b) => a.r.left < b.r.right && b.r.left < a.r.right && a.r.top < b.r.bottom && b.r.top < a.r.bottom).map((b) => `${a.name} / ${b.name}`),
      ]);
    });
    expect(await clashes()).toEqual([]);
    // At the end of the page the last words can be scrolled clear of the round button.
    await page.locator("#next-button").evaluate((e) => e.remove());
    await page.evaluate(() => scrollTo(0, document.body.scrollHeight));
    const gap = await page.evaluate(() => document.querySelector("[data-float-stack]")!.getBoundingClientRect().top - document.querySelector("#main > :last-child")!.getBoundingClientRect().bottom);
    expect(gap).toBeGreaterThanOrEqual(0);
  });
}
