import { spawn } from "node:child_process";
import { type Page, expect, test } from "@playwright/test";
import type { ChannelView, StatusView } from "@/lib/contract";
import { login, logout } from "./helpers";

/** One regression test per finding of the first code review that shows in the browser. */
const LONG = "http://localhost:3104";
const focused = (page: Page) => page.evaluate(() => document.activeElement?.getAttribute("data-node") ?? document.activeElement?.getAttribute("data-row") ?? document.activeElement?.id);

test("signing out works from a tab opened under an earlier session", async ({ page, context }) => {
  await login(page);
  const other = await context.newPage();
  await other.goto("/");
  await logout(other);
  await expect(other).toHaveURL(/\/login$/);
  await login(other);

  const codes: number[] = [];
  page.on("response", (r) => { if (r.url().endsWith("/api/auth/logout")) codes.push(r.status()); });
  await logout(page);
  await expect(page).toHaveURL(/\/login$/);
  await expect(page.getByLabel("Парола", { exact: true })).toBeVisible();
  expect(codes).toEqual([403, 200]); // The server check stays. Only the answer to it changed.
  expect((await page.request.get("/api/status")).status()).toBe(401);
});

test("a sign-out that keeps failing says so and stays put", async ({ page }) => {
  await login(page);
  await page.route("**/api/auth/logout", (route) => route.fulfill({ status: 403, json: { error: "forbidden" } }));
  await logout(page);
  await expect(page.getByRole("button", { name: "Не стана. Опитай пак" })).toBeEnabled();
  await expect(page).toHaveURL("http://localhost:3101/");
});

test("one traffic pulse per snapshot, not per poll or visit", async ({ page }) => {
  await page.addInitScript(() => {
    const w = window as unknown as { pulses: Set<number> };
    w.pulses = new Set();
    // Several paths pulse together, so starts within one second are one pulse.
    document.addEventListener("animationstart", (e) => { if (e.animationName === "flow") w.pulses.add(Math.round(performance.now() / 1000)); });
  });
  const pulses = () => page.evaluate(() => {
    const times = [...(window as unknown as { pulses: Set<number> }).pulses].sort((a, b) => a - b);
    return times.filter((t, i) => i === 0 || t - times[i - 1]! > 1).length;
  });
  await login(page);
  await expect.poll(pulses).toBe(1);
  await expect(page.locator(".flow-layer")).toHaveCount(0); // finished

  const body = (await (await page.request.get("/api/status")).json()) as StatusView;
  let generatedAt = body.source.generatedAt!;
  await page.route("**/api/status", (route) => route.fulfill({ json: { ...body, source: { ...body.source, generatedAt } } }));
  const poll = async () => {
    // Coming back to the tab polls at once when the last poll is old enough.
    const done = page.waitForResponse("**/api/status");
    await page.evaluate(() => {
      const before = Date.now;
      Date.now = () => before() + 60_000;
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await done;
    await page.waitForTimeout(2500);
  };
  await poll();
  const settled = await pulses(); // the server may have made a new sample snapshot meanwhile
  await poll();
  await poll();
  expect(await pulses()).toBe(settled);

  await page.getByRole("navigation").getByRole("link", { name: "Аларми" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Аларми" })).toBeVisible();
  await page.getByRole("navigation").getByRole("link", { name: "Карта" }).click();
  await page.waitForTimeout(1500);
  expect(await pulses()).toBe(settled);

  generatedAt = new Date(Date.parse(generatedAt) + 30_000).toISOString();
  await poll();
  expect(await pulses()).toBe(settled + 1);
});

test("the sample notice follows the messages on screen, not the other source", async ({ page }) => {
  await page.clock.install();
  await login(page, "", "/channels/alerts");
  await expect(page.getByTestId("mock-notice")).toHaveCount(1);
  const status = (await (await page.request.get("/api/status")).json()) as StatusView;
  const feed = (await (await page.request.get("/api/channels/alerts")).json()) as ChannelView;

  // Only the map switches to live. The sample messages stay, and so must the notice.
  await page.route("**/api/status", (route) => route.fulfill({ json: { ...status, mode: "live" } }));
  await page.route("**/api/channels/alerts", (route) => route.abort());
  await page.clock.runFor(31_000);
  await expect(page.getByText("Няма връзка с Live OS. Съобщенията")).toBeVisible();
  await expect(page.getByRole("article")).toHaveCount(3);
  await expect(page.getByTestId("mock-notice")).toHaveCount(1);

  // Only the messages switch to live: they are real, so the notice must go.
  await page.unroute("**/api/status");
  await page.unroute("**/api/channels/alerts");
  await page.route("**/api/channels/alerts", (route) => route.fulfill({ json: { ...feed, mode: "live" } }));
  await page.clock.runFor(31_000);
  await expect(page.getByTestId("mock-notice")).toHaveCount(0);
});

test("an incomplete or repeated feed never says there are no alarms", async ({ page }) => {
  await page.clock.install();
  await login(page, "", "/channels/alerts");
  const feed = (await (await page.request.get("/api/channels/alerts")).json()) as ChannelView;
  let source: Partial<ChannelView["source"]> = { rejected: 2 };
  await page.route("**/api/channels/alerts", (route) => route.fulfill({ json: { ...feed, items: [], source: { ...feed.source, ...source } } }));
  await page.clock.runFor(31_000);
  await expect(page.getByText("не се четат: 2")).toBeVisible();
  await expect(page.getByText("Няма аларми.")).toHaveCount(0);
  source = { generatedAt: "2020-01-01T00:00:00.000Z" };
  await page.clock.runFor(31_000);
  await expect(page.getByRole("main").getByText("Източникът не праща нови данни").last()).toBeVisible();
  await expect(page.getByText("Няма аларми.")).toHaveCount(0);
});

test("long discovered names stay inside their place at every width", async ({ page }) => {
  await login(page, LONG);
  for (const width of [320, 375, 768, 1024, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    const result = await page.locator(".map-node").evaluateAll((nodes) => {
      const labels = nodes.flatMap((n) => [...n.querySelectorAll(":scope > span:not(:first-child)")].map((s) => {
        const r = s.getBoundingClientRect();
        return { id: (n as HTMLElement).dataset.node, x: r.x, y: r.y, r: r.right, b: r.bottom, lines: Math.round(r.height / parseFloat(getComputedStyle(s).lineHeight)) };
      }));
      const legend = document.querySelector('[aria-label="Какво означават знаците"]')!.getBoundingClientRect().top;
      return {
        onLegend: labels.filter((l) => l.b > legend).map((l) => l.id),
        page: document.documentElement.scrollWidth - innerWidth,
        outside: labels.filter((l) => l.x < 0 || l.r > innerWidth).map((l) => l.id),
        tall: labels.filter((l) => l.lines > 2).map((l) => l.id),
        clashes: labels.flatMap((a, i) => labels.slice(i + 1)
          .filter((b) => a.id !== b.id && a.x < b.r && b.x < a.r && a.y < b.b && b.y < a.b).map((b) => `${a.id} / ${b.id}`)),
      };
    });
    expect(result, `${width}px`).toEqual({ onLegend: [], page: 0, outside: [], tall: [], clashes: [] });
    for (const id of ["extra-0", "extra-1"]) {
      await page.locator(`[data-node="${id}"]`).click();
      await expect(page.locator(`[data-node="${id}"]`)).toHaveAttribute("aria-pressed", "true");
      await page.keyboard.press("Escape");
    }
    await page.screenshot({ path: `test-results/shots/long-${width}.png`, fullPage: true });
  }
  // The whole name is still there for a screen reader and in the details.
  const name = "Централизирано наблюдение на системите и агентите";
  await page.getByRole("button", { name }).click();
  await expect(page.getByRole("heading", { level: 2, name })).toBeVisible();
});

test("closing details returns the keyboard to where it was", async ({ page }) => {
  await login(page);
  const close = page.getByRole("button", { name: "Затвори" });
  const opened = (name: string) => expect(page.getByRole("heading", { level: 2, name, exact: true })).toBeFocused();

  // From a building, also after moving around inside the panel.
  await page.locator('[data-node="archestra"]').press("Enter");
  await opened("Archestra");
  await page.getByTestId("node-panel").locator("summary").filter({ hasText: "MCP сървъри" }).click();
  await page.getByTestId("node-panel").getByRole("button", { name: /^Kaneo/ }).press("Enter");
  await opened("Kaneo");
  await close.press("Enter");
  await expect.poll(() => focused(page)).toBe("archestra");

  // From the attention list, with the browser's Back.
  await page.getByRole("button", { name: /^Researcher/ }).press("Enter");
  await opened("Researcher");
  await page.goBack();
  await expect.poll(() => focused(page)).toBe("archestra/agent/researcher");

  // From a direct link there is no opener, so the building it belongs to.
  await page.goto("/?node=proxmox%2Fhost%2Famd");
  // The panel takes the focus once when it opens. A key pressed before that is lost.
  await expect.poll(() => focused(page)).toBe("node-title");
  await close.press("Enter");
  await expect.poll(() => focused(page)).toBe("proxmox");
});

test("a part removed while open does not take the keyboard with it", async ({ page }) => {
  await page.clock.install();
  await login(page);
  const status = (await (await page.request.get("/api/status")).json()) as StatusView;
  await page.locator('[data-node="jarvis"]').press("Enter");
  await expect(page.getByRole("heading", { level: 2, name: "Jarvis" })).toBeFocused();
  await page.route("**/api/status", (route) => route.fulfill({ json: { ...status, nodes: status.nodes.filter((n) => n.id !== "jarvis") } }));
  await page.clock.runFor(31_000);
  await expect(page.getByText("Тази част вече не е на картата")).toBeVisible();
  expect(await focused(page)).toBe("attention-title");
});

test("the server refuses to start when sessions cannot be stored", async ({ request }) => {
  const start = (port: number, db: string) => spawn("node", ["tests/e2e/serve.mjs", String(port)], {
    env: { ...process.env, LIVEOS_ORIGIN: `http://localhost:${port}`, LIVEOS_PASSWORD: process.env.E2E_PASSWORD, LIVEOS_DB_PATH: db },
  });
  const broken = start(3121, "/dev/null/live-os.db");
  let log = "";
  broken.stderr.on("data", (chunk) => (log += chunk));
  const code = await new Promise((resolve) => {
    broken.on("exit", resolve);
    setTimeout(() => resolve("still running"), 10_000);
  });
  const health = await request.get("http://localhost:3121/api/health").then((r) => r.status(), () => "no answer");
  broken.kill();
  expect({ code, health }).toEqual({ code: 1, health: "no answer" });
  expect(log).toContain("[live-os] cannot start:");

  const working = start(3122, `./test-results/start-${Date.now()}.db`);
  try {
    await expect.poll(() => request.get("http://localhost:3122/login").then((r) => r.status(), () => 0), { timeout: 10_000 }).toBe(200);
  } finally {
    working.kill();
  }
});
