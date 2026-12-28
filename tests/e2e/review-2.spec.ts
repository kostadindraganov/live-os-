import { type Page, type Route, expect, test } from "@playwright/test";
import type { ChannelView } from "@/lib/contract";
import { login, refreshChannel } from "./helpers";

/** The exact sequences that the second code review reproduced in a browser. */
const SCRIPTED = "http://localhost:3105";

test("an unreadable source: no all-clear, and an old document does not heal it", async ({ page, request }) => {
  test.setTimeout(150_000);
  const start = Date.now();
  const iso = (ms: number) => new Date(ms).toISOString();
  const set = (documents: Record<string, unknown>) => request.post("http://localhost:3192/documents", { data: documents });
  const status = (nodes: unknown[]) => ({ version: 1, generatedAt: iso(Date.now()), nodes, links: [] });
  const good = () => status([{ id: "archestra", state: "ok", observedAt: iso(Date.now()) }]);
  const feed = (at: number, items: unknown[]) => ({ version: 1, generatedAt: iso(at), items });
  const serverCache = () => page.waitForTimeout(20_500);
  const verdict = page.getByTestId("verdict");
  const main = page.getByRole("main");
  const alerts = () => page.goto(`${SCRIPTED}/channels/alerts`);

  const original = feed(start - 60_000, []);
  await set({ "/status": good(), "/feed": original });
  await login(page, SCRIPTED);
  await expect(verdict).toHaveText("Всичко свързано работи");
  await expect(main).toContainText("Нищо не чака");
  await alerts();
  await expect(main).toContainText("Няма аларми.");

  await set({ "/status": status([{ id: "archestra", state: "ok" }]), "/feed": feed(start - 30_000, [{ id: "alarm" }]) });
  await serverCache();
  await page.goto(SCRIPTED);
  await expect(page.getByRole("banner")).toContainText("Данните от източника не се четат");
  await expect(verdict).toHaveText("Данните от източника не се четат");
  await expect(main).toContainText("Не знаем дали нещо чака");
  await expect(page.locator('[data-node="archestra"]')).toHaveAttribute("data-state", "ok");
  await alerts();
  await expect(main).toContainText("Данните от източника не се четат");
  await expect(main).not.toContainText("Няма аларми.");

  await set({ "/status": good(), "/feed": original });
  await serverCache();
  await page.goto(SCRIPTED);
  await expect(verdict).toHaveText("Всичко свързано работи");
  await alerts();
  await expect(main).toContainText("Данните от източника не се четат");
  await expect(main).not.toContainText("Няма аларми.");

  await set({ "/feed": feed(Date.now(), []) });
  await serverCache();
  await alerts();
  await expect(main).toContainText("Няма аларми.");
});

/** Start a real refresh after hydration; overlap it with the next periodic poll. */
async function overlap(page: Page) {
  await page.clock.install();
  await page.addInitScript(() => {
    const fetch = window.fetch.bind(window);
    window.fetch = (input, init) => input === "/api/channels/alerts"
      // Deliver a late result even after cancellation so the newest-request guard is tested too.
      ? fetch(input, { ...init, signal: null }) : fetch(input, init);
  });
  await login(page, "", "/channels/alerts");
  const view = (await (await page.request.get("/api/channels/alerts")).json()) as ChannelView;
  const at = (seconds: number, items: ChannelView["items"]): ChannelView => ({
    ...view, items, source: { ...view.source, generatedAt: new Date(Date.parse(view.source.generatedAt!) + seconds * 1000).toISOString() },
  });
  const held: Route[] = [];
  await page.route("**/api/channels/alerts", (route) => { held.push(route); });
  await refreshChannel(page, "alerts");
  await expect.poll(() => held.length).toBe(1);
  await page.clock.runFor(31_000);
  await expect.poll(() => held.length).toBe(2);
  const alarm = { ...view.items[0]!, id: "new", level: "blocked" as const, title: "Нова спряна задача" };
  await held[1]!.fulfill({ json: at(30, [alarm]) });
  await expect(page.getByRole("heading", { name: alarm.title })).toBeVisible();
  const late = (answer: (route: Route) => Promise<void>) => answer(held[0]!);
  const stillThere = async () => {
    await page.waitForTimeout(400);
    await expect(page.getByRole("heading", { name: alarm.title })).toBeVisible();
    await expect(page.getByText("Няма аларми.")).toHaveCount(0);
    await expect(page.getByText("Няма връзка с Live OS")).toHaveCount(0);
  };
  return { late, stillThere, older: at(0, []) };
}

test("a late, older answer does not replace a newer alarm", async ({ page }) => {
  const { late, stillThere, older } = await overlap(page);
  await late((route) => route.fulfill({ json: older }));
  await stillThere();
});

test("a late error of an older request does not claim a lost connection", async ({ page }) => {
  const { late, stillThere } = await overlap(page);
  await late((route) => route.abort());
  await stillThere();
});

test("leaving the map during a pulse does not play it again", async ({ page }) => {
  await page.addInitScript(() => {
    const w = window as unknown as { starts: number[]; ends: number };
    w.starts = [];
    w.ends = 0;
    document.addEventListener("animationstart", (e) => {
      if (e.animationName !== "flow") return;
      w.starts.push(performance.now());
      // Held at its start, so that a slow machine can still leave before the end.
      for (const a of (e.target as Element).getAnimations()) a.pause();
    });
    document.addEventListener("animationend", (e) => { if (e.animationName === "flow") w.ends++; });
  });
  const read = () => page.evaluate(() => {
    const { starts, ends } = window as unknown as { starts: number[]; ends: number };
    return { paths: starts.length, ends, spread: starts.length ? Math.max(...starts) - Math.min(...starts) : 0 };
  });
  // One snapshot only: later polls bring nothing new.
  await page.route("**/api/status", (route) => route.abort());
  await login(page);
  await expect.poll(async () => (await read()).paths).toBeGreaterThan(0);
  const first = await read();
  expect(first.ends).toBe(0); // still playing

  const nav = page.getByRole("navigation");
  await nav.getByRole("link", { name: "Списък" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Всички системи" })).toBeVisible();
  expect((await read()).ends).toBe(0); // left before the end
  await page.waitForTimeout(300);
  await nav.getByRole("link", { name: "Карта" }).click();
  await expect(page.locator(".path-live").first()).toBeAttached();
  await page.waitForTimeout(2200);
  const after = await read();
  expect(after.paths).toBe(first.paths);
  expect(after.spread).toBeLessThan(500);
});
