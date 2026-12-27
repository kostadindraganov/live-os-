import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { omniSource } from "../omni-source";
import { login } from "./helpers";

const site = "http://localhost:3129";
const source = "http://localhost:3199";
const day = 86_400_000;

test("OmniGraph · real collector, authenticated sidebar, first day, new receipt, sparse growth and outage", async ({ page, request }) => {
  test.setTimeout(95_000);
  const start = Date.now() - 300_000;
  const lab = await omniSource(start);
  try {
    let collector = lab.collector();
    const publish = async (at: number, unknownMachine = false) => {
      await collector.cycle(at);
      const snapshot = JSON.parse(collector.documents!.status);
      if (unknownMachine) snapshot.nodes.find((n: { id: string }) => n.id === "omnigraph").power = "unknown";
      expect((await request.post(`${source}/documents`, { data: { "/status": snapshot } })).ok()).toBe(true);
      return snapshot.generatedAt;
    };
    const show = async (at: string) => {
      await expect.poll(async () => (await (await page.request.get(`${site}/api/status?fresh`)).json()).source.generatedAt, { timeout: 8000 }).toBe(at);
      await page.goto(`${site}/?node=omnigraph`);
    };
    // Fast-forward the collector's first four idle minutes, not the browser polling path.
    await collector.cycle(start);
    const added = start + 1000;
    lab.data.work.unshift(lab.receipt(4, added)); lab.data.extra = 1;
    await publish(start + 240_000);
    await page.setViewportSize({ width: 375, height: 812 });
    await login(page, site);
    await page.locator('[data-node="omnigraph"]').click();
    const panel = page.getByTestId("omni-panel");
    const graph = (id: string) => panel.locator(`[data-graph="${id}"]`);
    const pageFit = async () => {
      const issues = await page.getByTestId("node-panel").evaluate((el) => [el, ...el.querySelectorAll<HTMLElement>("*")].filter((n) => {
        const css = getComputedStyle(n);
        return (/(scroll|auto)/.test(css.overflowY) && n.scrollHeight > n.clientHeight + 1) ||
          (/(scroll|auto)/.test(css.overflowX) && n.scrollWidth > n.clientWidth + 1);
      }).map((e) => e.tagName));
      expect(issues).toEqual([]);
      expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBe(0);
    };
    const work = graph("agent-work");
    await expect(work).toContainText("25 възли");
    expect(await panel.locator("[data-graph]").evaluateAll((all) => all.map((e) => e.getAttribute("data-graph")))).toEqual(["agent-work", "engineering", "brain", "archive"]);
    await expect(graph("engineering")).toContainText("0 връзки");
    await expect(graph("engineering")).toContainText("Остарял");
    await expect(graph("archive")).not.toContainText("Остарял");
    await expect(graph("brain")).toContainText("281 възли");
    await expect(graph("brain").locator("summary,details")).toHaveCount(0);
    await expect(panel.getByRole("link", { name: "Към борда в Kaneo" })).toHaveAttribute("href", "https://board.invalid");
    await expect(panel).toContainText("sync-worker");
    await work.locator("summary").click();
    await expect(work).toContainText("Първо измерване");
    await expect(work.locator("[data-growth] circle")).toHaveCount(1);
    await pageFit();
    await panel.screenshot({ path: "test-results/shots/omni-first-375.png" });
    const live = await publish(start + 300_000);
    // No reload or manual refresh: wait for the ordinary foreground update of this open panel.
    await expect(work).toContainText("26 възли", { timeout: 40_000 });
    const delay = Date.now() - added;
    console.info(`OmniGraph end to end: ${delay} ms including 299000 simulated ms`);
    expect(delay).toBeLessThanOrEqual(360_000);
    const status = await (await page.request.get(`${site}/api/status`)).json();
    expect(status.source.generatedAt).toBe(live);
    expect(JSON.stringify(status)).not.toMatch(/graphStats|WorkItem|sync-worker|private-path-canary/);
    await expect(work).toContainText("13 връзки");
    await expect(work).toContainText("7 дни: 3");
    await work.locator("summary").click();
    await panel.screenshot({ path: "test-results/shots/omni-overview-375.png" });

    // A different local timeline: only the seven days actually sampled are plotted. There was a day offline.
    collector = lab.collector();
    for (const i of [7, 6, 5, 3, 2, 1]) {
      lab.data.extra = 14 - 2 * i;
      await collector.cycle(start - day * i);
    }
    lab.data.extra = 14;
    await show(await publish(Date.now()));
    await work.locator("summary").click();
    await expect(work).toContainText("Възли +14");
    await expect(work.getByText("WorkItem")).toBeVisible();
    await expect(work.locator("[data-growth] circle")).toHaveCount(7);
    await expect(work.locator("[data-growth] line")).toHaveCount(10); // missing day: not joined across it
    await pageFit();
    await panel.screenshot({ path: "test-results/shots/omni-growth-375.png" });
    const a11y = await new AxeBuilder({ page }).include('[data-testid="omni-panel"]').analyze();
    expect(a11y.violations.map((v) => v.id)).toEqual([]);
    await page.setViewportSize({ width: 1440, height: 900 });
    await pageFit();
    await page.getByTestId("node-panel").screenshot({ path: "test-results/shots/omni-desktop.png" });
    // A pending VM check is not an outage of the separate graph API.
    await show(await publish(Date.now(), true));
    await expect(page.locator('[data-node="omnigraph"]')).toHaveAttribute("data-state", "unknown");
    await expect(work).toContainText("39 възли");
    lab.data.missing = true;
    collector = lab.collector();
    await show(await publish(Date.now()));
    await page.setViewportSize({ width: 375, height: 812 });
    await expect(panel).toContainText("Открити графове: 4");
    await expect(panel).toContainText("omnigraph__snapshot");
    await expect(panel).not.toContainText(/39 възли|sync-worker|WorkItem/);
    await pageFit();
    await panel.screenshot({ path: "test-results/shots/omni-tool-375.png" });
    lab.data.stopped = true;
    await show(await publish(Date.now()));
    await page.setViewportSize({ width: 375, height: 812 });
    await expect(panel.getByText("Не се чете", { exact: true })).toBeVisible();
    await expect(panel).not.toContainText(/\d|sync-worker|WorkItem/);
    await expect(panel.locator("[data-graph]")).toHaveCount(0);
    await pageFit();
    await panel.screenshot({ path: "test-results/shots/omni-stopped-375.png" });
  } finally { lab.close(); }
});
