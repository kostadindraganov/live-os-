import { type Page, expect, test } from "@playwright/test";
import type { ChannelView, StatusView } from "@/lib/contract";
import { login, refreshChannel } from "./helpers";

const EMPTY = "http://localhost:3103";
const overflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - innerWidth);

test("switching channel tabs replaces the old feed with a loading state", async ({ page }) => {
  const reports = Promise.withResolvers<void>();
  // Hold the route itself, including any prefetch, rather than the later client feed poll.
  await page.route((url) => url.pathname === "/channels/reports", async (route) => {
    await reports.promise;
    await route.continue();
  });
  const nav = page.getByRole("navigation", { name: "Основна навигация" });
  const main = page.getByRole("main");
  const alarm = main.getByText("Няма свежи данни от базата DuckDB / Corpus", { exact: true });
  const report = main.getByText("Архивите са проверени", { exact: true });
  const loading = main.getByRole("status").filter({ hasText: "Зареждам раздела…" });
  try {
    await login(page, "", "/channels/alerts");
    await refreshChannel(page, "alerts");
    await expect(alarm).toBeVisible();
    await nav.getByRole("link", { name: "Доклади", exact: true }).click();
    await expect(alarm).toBeHidden();
    await expect(report).toBeHidden();
    await expect(loading).toBeVisible();

    reports.resolve();
    await expect(report).toBeVisible();
    await expect(alarm).toBeHidden();
    await expect(loading).toBeHidden();
    await nav.getByRole("link", { name: "Аларми", exact: true }).click();
    await expect(alarm).toBeVisible();
    await expect(report).toBeHidden();
    await expect(loading).toBeHidden();
  } finally { reports.resolve(); }
});

test("phone: a newer tab can replace a section that is still loading", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  const scripts = Promise.withResolvers<void>();
  await page.route((url) => url.pathname === "/channels/scripts", async (route) => {
    await scripts.promise;
    await route.continue();
  });
  const nav = page.getByRole("navigation", { name: "Основна навигация" });
  const oldHeading = page.getByRole("heading", { level: 1, name: "Аларми" });
  const loading = page.getByRole("status").filter({ hasText: "Зареждам раздела…" });
  try {
    await login(page, "", "/channels/alerts");
    await refreshChannel(page, "alerts");
    await expect(oldHeading).toBeVisible();
    await nav.getByRole("button", { name: "Още" }).click();
    await nav.getByRole("link", { name: "Скриптове" }).click();
    await expect(oldHeading).toBeHidden();
    await expect(loading).toBeVisible();

    await nav.getByRole("link", { name: "Доклади" }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Доклади" })).toBeVisible();
    await expect(loading).toBeHidden();
  } finally { scripts.resolve(); }
});

test("phone: the rest of the navigation is behind one button and nothing is cut off", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await login(page);
  const nav = page.getByRole("navigation");
  const more = nav.getByRole("button", { name: "Още" });
  await page.waitForLoadState("networkidle"); // the first page of a cold server: wait until its scripts run
  await more.click();
  await expect(more).toHaveAttribute("aria-expanded", "true");
  await page.screenshot({ path: "test-results/shots/phone-more.png" });
  await page.keyboard.press("Escape");
  await expect(nav.getByRole("link", { name: "Скриптове" })).toBeHidden();
  await expect(more).toBeFocused();
  await more.click();
  await page.locator("main p").first().click();
  await expect(more).toHaveAttribute("aria-expanded", "false");
  for (const name of ["Скриптове", "Диагностика"]) {
    await more.click();
    await nav.getByRole("link", { name }).click();
    await expect(page.getByRole("heading", { level: 1, name })).toBeVisible();
    await expect(more).toHaveAttribute("aria-expanded", "false");
    await expect(more).toHaveAttribute("data-current", "true");
    await expect(more).toHaveAccessibleDescription(`Текущ раздел: ${name}`);
    expect(await overflow(page)).toBe(0);
  }
  await nav.getByRole("link", { name: "Аларми" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Аларми" })).toBeVisible();
  await expect(more).toHaveAccessibleDescription("");
  await more.click();
  await nav.getByRole("link", { name: "Списък" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Всички системи" })).toBeVisible();
});

test("wider screens show all seven places in one row", async ({ page }) => {
  await login(page);
  for (const width of [768, 900, 1024, 1280, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    const links = page.getByRole("navigation").getByRole("link");
    await expect(links).toHaveCount(7);
    const boxes = await links.evaluateAll((all) => all.map((a) => { const r = a.getBoundingClientRect(); return { y: r.y, x: r.x, right: r.right, cut: a.scrollWidth > a.clientWidth }; }));
    expect(new Set(boxes.map((b) => b.y)).size, `${width}px`).toBe(1);
    expect(boxes.every((b, i) => !b.cut && b.right <= width && (i === 0 || b.x >= boxes[i - 1]!.right)), `${width}px`).toBe(true);
    expect(await overflow(page), `${width}px`).toBe(0);
    if (width >= 1024) {
      const top = await page.getByRole("button", { name: "Профил" }).evaluate((e) => e.getBoundingClientRect().y);
      expect(Math.abs(top - boxes[0]!.y), `${width}px, header in one row`).toBeLessThan(5);
    }
  }
});

test("scripts: trouble first, a tap opens the details, and they lead to the map", async ({ page }) => {
  await login(page, "", "/channels/scripts");
  const rows = page.locator("[data-script]");
  await expect(rows).toHaveCount(4);
  await expect(rows.nth(0)).toContainText("release-check");
  await expect(rows.nth(0)).toContainText("Грешка, код 21");
  await expect(rows.nth(1)).toContainText("Откри проблем");
  await expect(rows.nth(1)).toHaveAttribute("data-state", "ok"); // it did its job, so it is not red
  await expect(rows.nth(2)).toBeHidden(); // what is fine is a count until asked for
  await page.locator("[data-fine] > summary").click();
  await expect(rows.nth(2)).toContainText("Мина успешно");
  await expect(page.getByText("Код от последното пускане").first()).toBeHidden();
  await rows.nth(0).locator("summary").click();
  await expect(rows.nth(0)).toContainText("Следващо пускане");
  await expect(rows.nth(0)).toContainText(/след 2[01] часа/);
  await expect(page.getByRole("article")).toHaveCount(2);
  await rows.nth(0).getByRole("link", { name: "Покажи на картата" }).click();
  await expect(page.getByTestId("node-panel")).toContainText("Скриптът спря с код 21");
  await expect(page.getByTestId("node-panel")).toContainText("Последно пускане");
});

test("an error is a red marker on its system and a line in the side panel", async ({ page }) => {
  await login(page);
  const building = page.locator('[data-node="ops-scripts"]');
  const badge = building.locator(".map-badge");
  await expect(badge).toHaveText(/^1 с проблем$/);
  expect(await badge.evaluate((e) => getComputedStyle(e).backgroundColor)).toBe("rgb(196, 22, 42)");
  const panel = page.getByRole("complementary", { name: "Подробности" });
  await expect(panel.locator("[data-critical]")).toContainText("release-check");
  await building.click();
  await page.getByTestId("node-panel").getByRole("button", { name: /^release-check/ }).click();
  await expect(page.getByTestId("node-panel")).toContainText("Скриптът спря с код 21");
});

test("the first screen: the map, three channels and only critical errors", async ({ page }) => {
  await login(page);
  const side = page.getByRole("complementary", { name: "Подробности" });
  await expect(side.getByRole("heading")).toHaveText(["Проблеми 2", "Последни съобщения"]);
  await expect(side).not.toContainText("Ops Watcher"); // small errors wait in Диагностика
  await expect(side.getByRole("link", { name: "Още 5 за преглед в Диагностика" })).toBeVisible();
  await expect(side.locator('[data-latest="alerts"]')).toContainText("Няма свежи данни от базата");
  await expect(side.locator('[data-latest="reports"]')).toContainText("Архивите са проверени");
  await side.locator('[data-latest="learning"]').click();
  await expect(page.getByRole("heading", { level: 1, name: "Учене" })).toBeVisible();
});

/** Every red marker on the map, added up. */
const markers = (page: Page) => page.locator(".map-node").evaluateAll((nodes) => nodes.reduce((sum, n) => {
  const badge = n.querySelector(".map-badge.bg-blocked");
  const unit = n.classList.contains("map-unit") && (n as HTMLElement).dataset.state === "blocked";
  return sum + (badge ? parseInt(badge.textContent!, 10) : unit ? 1 : 0);
}, 0));

test("the errors panel counts what the map marks; six are shown and Диагностика has all", async ({ page }) => {
  await page.clock.install();
  await login(page);
  const critical = page.locator("[data-critical]");
  await expect(critical).toHaveAttribute("data-critical", "2");
  expect(await markers(page)).toBe(2);
  const body = (await (await page.request.get("/api/status")).json()) as StatusView;
  const stop = new Set(["archestra/mcp/vercel", "archestra/mcp/gmail", "archestra/agent/audit-agent", "coolify", "coolify/service/kaneo", "ninerouter/model/voyage"]);
  await page.route("**/api/status", (route) => route.fulfill({
    json: { ...body, nodes: body.nodes.map((n) => (stop.has(n.id) ? { ...n, state: "blocked", blockedReason: "Изтекъл достъп." } : n)) },
  }));
  await page.clock.runFor(31_000);
  await expect(critical).toHaveAttribute("data-critical", "8");
  // MCP slots do not jump across the fold on failure; all markers are visible after expanding.
  await page.getByRole("button", { name: /^Покажи всички .* MCP сървъра$/ }).click();
  expect(await markers(page)).toBe(8);
  await expect(critical.getByRole("button")).toHaveCount(6);
  await page.getByRole("link", { name: "Виж всички 8 в Диагностика" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Диагностика" })).toBeVisible();
  const blocked = page.locator('[data-trouble="blocked"]');
  await expect(blocked.getByRole("link")).toHaveCount(8);
  await blocked.getByRole("link", { name: /^Vercel/ }).click();
  await expect(page.getByTestId("node-panel")).toContainText("Изтекъл достъп.");
});

test("Proxmox shows both machines with what runs and what is stopped, in text that is easy to read", async ({ page }) => {
  await login(page);
  await page.locator('[data-node="proxmox"]').click();
  const panel = page.getByTestId("node-panel");
  await expect(panel.getByRole("button", { name: /^amd/ })).toContainText("Контейнери работят: 15. Контейнери спрени: 12");
  await expect(panel.getByRole("button", { name: /^lenovoto/ })).toContainText("Контейнери работят: 9. Контейнери спрени: 8");
  for (const id of ["proxmox", "archestra", "coolify", "corpus"]) {
    await page.goto(`/?node=${id}`);
    await page.waitForTimeout(400); // the panel fades in
    // Contrast of every text in the panel with what is really behind it. AA asks for 4.5.
    const weakest = await panel.evaluate((root) => {
      const rgb = (c: string) => c.match(/[\d.]+/g)!.map(Number);
      const light = (c: number[]) => c.slice(0, 3).map((v) => v / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
        .reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i]!, 0);
      const behind = (e: Element | null): number[] => {
        if (!e) return [255, 255, 255];
        const c = rgb(getComputedStyle(e).backgroundColor);
        return c.length === 4 && c[3] === 0 ? behind(e.parentElement) : c;
      };
      const seen = (e: Element) => { let o = 1; for (let x: Element | null = e; x; x = x.parentElement) o *= Number(getComputedStyle(x).opacity); return o; };
      return Math.min(...[...root.querySelectorAll("*")]
        .filter((e) => e.checkVisibility() && [...e.childNodes].some((n) => n.nodeType === 3 && n.textContent!.trim()))
        .map((e) => {
          const [a, b] = [light(rgb(getComputedStyle(e).color)), light(behind(e))];
          return seen(e) < 1 ? 0 : (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
        }));
    });
    expect(weakest, id).toBeGreaterThanOrEqual(7);
  }
});

test("a script that never finished a run is unknown, never fine", async ({ page }) => {
  await page.clock.install();
  await login(page, "", "/channels/scripts");
  // The server-rendered header can appear before the client installs its polling timer.
  await page.waitForLoadState("networkidle");
  const body = (await (await page.request.get("/api/status")).json()) as StatusView;
  await page.route("**/api/status", (route) => route.fulfill({
    json: { ...body, nodes: body.nodes.map((n) => (n.id.endsWith("/quota-check") ? { ...n, lastUsedAt: undefined, exitCode: undefined } : n)) },
  }));
  const poll = page.waitForResponse("**/api/status");
  await page.clock.runFor(31_000);
  expect((await poll).ok()).toBe(true);
  const row = page.locator('[data-script="ops-scripts/script/quota-check"]');
  await expect(row).toHaveAttribute("data-state", "unknown");
  await expect(row).toContainText("Неизвестно");
  await expect(page.locator("[data-fine]")).toContainText("Наред 1");
});

for (const [name, width, height] of [["phone", 375, 812], ["tablet", 768, 1024], ["desktop", 1440, 900]] as const) {
  test(`${name}: one part is open at a time, and Esc, Back and the button close it`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await login(page);
    const panel = page.getByTestId("node-panel");
    const archestra = page.locator('[data-node="archestra"]');
    const list = page.getByRole("heading", { name: /^Проблеми/ });
    for (const close of ["Escape", "Back", "button"]) {
      await archestra.click();
      await expect(panel).toHaveCount(1);
      await expect(list).toBeHidden();
      if (width < 1024) {
        await expect(archestra).toBeHidden();
        expect(await panel.evaluate((e) => e.getBoundingClientRect().width)).toBeGreaterThanOrEqual(width - 48);
        await expect(panel.getByRole("button", { name: "Затвори" })).toBeInViewport();
        await page.waitForTimeout(300);
        await page.screenshot({ path: `test-results/shots/${name}-open.png` });
      }
      // Inside it, too, one list at a time.
      const lists = panel.locator("details");
      await lists.nth(0).locator("summary").click();
      await lists.nth(1).locator("summary").click();
      await expect(panel.locator("details[open]")).toHaveCount(1);
      if (close === "Escape") await page.keyboard.press("Escape");
      else if (close === "Back") await page.goBack();
      else await panel.getByRole("button", { name: "Затвори" }).click();
      await expect(panel).toHaveCount(0);
      await expect(list).toBeVisible();
      await expect(archestra).toBeFocused();
    }
  });
}

test("phone: text is 16 px or more, everything to tap is 44 px or more, cobalt is only for working parts", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await login(page);
  for (const path of ["/", "/?node=archestra", "/?node=ops-scripts%2Fscript%2Frelease-check", "/systems", "/channels/alerts", "/channels/reports", "/channels/learning", "/channels/scripts", "/channels/diagnostics"]) {
    await page.goto(path);
    // Open everything that opens, without the one-at-a-time rule.
    await page.locator("details").evaluateAll((all) => all.forEach((d) => { d.removeAttribute("name"); (d as HTMLDetailsElement).open = true; }));
    const wrong = await page.evaluate(() => {
      const seen = (e: Element) => e.checkVisibility({ visibilityProperty: true }) && !e.closest(".sr-only") && !e.matches('[href="#main"]');
      const say = (e: Element) => `${e.tagName} ${(e.textContent ?? "").trim().slice(0, 30)}`;
      const all = [...document.querySelectorAll("body *")].filter(seen);
      return {
        small: all.filter((e) => [...e.childNodes].some((n) => n.nodeType === 3 && n.textContent!.trim()) && parseFloat(getComputedStyle(e).fontSize) < 16).map(say),
        tight: all.filter((e) => e.matches("a, button, summary")).filter((e) => { const r = e.getBoundingClientRect(); return r.height < 44 || r.width < 44; }).map(say),
        cobalt: all.filter((e) => getComputedStyle(e).color === "rgb(23, 70, 200)" && !e.closest("svg")).map(say),
      };
    });
    expect(wrong, path).toEqual({ small: [], tight: [], cobalt: [] });
    expect(await overflow(page), path).toBe(0);
  }
});

for (const width of [375, 768, 1440]) {
  test(`${width}px: Bulgarian text is in Sofia Sans, Mono holds only numbers and ids, and nothing is under 16 px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await login(page);
    for (const path of ["/", "/?node=archestra", "/?node=proxmox", "/?node=ops-scripts%2Fscript%2Frelease-check", "/systems", "/channels/alerts", "/channels/reports", "/channels/learning", "/channels/scripts", "/channels/diagnostics"]) {
      await page.goto(path);
      await page.locator("details").evaluateAll((all) => all.forEach((d) => { d.removeAttribute("name"); (d as HTMLDetailsElement).open = true; }));
      const found = await page.evaluate(() => {
        const own = (e: Element) => [...e.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent!.trim()).join("");
        const all = [...document.querySelectorAll("body *")].filter((e) => e.checkVisibility({ visibilityProperty: true }) && own(e));
        const mono = all.filter((e) => getComputedStyle(e).fontFamily.includes("Mono"));
        return {
          mono: mono.length,
          prose: mono.filter((e) => /\p{Script=Cyrillic}/u.test(own(e))).map(own),
          small: all.filter((e) => !e.closest(".sr-only") && parseFloat(getComputedStyle(e).fontSize) < 16).map((e) => `${own(e)} ${getComputedStyle(e).fontSize}`),
        };
      });
      expect({ path, prose: found.prose, small: found.small }).toEqual({ path, prose: [], small: [] });
      if (path === "/") expect(found.mono).toBeGreaterThan(10); // the numbers are still set apart
    }
  });
}

test("Диагностика says whether the data arrives, and claims nothing without it", async ({ page }) => {
  await page.clock.install();
  await login(page, "", "/channels/diagnostics");
  const main = page.getByRole("main");
  await expect(main).toContainText("Карта и системи. Обновено");
  await refreshChannel(page, "diagnostics");
  await page.route("**/api/channels/diagnostics", (route) => route.abort());
  await Promise.all([
    page.waitForEvent("requestfailed", req => new URL(req.url()).pathname === "/api/channels/diagnostics"),
    page.clock.runFor(31_000),
  ]);
  await expect(main).toContainText("Съобщения. Няма връзка с Live OS.");

  await login(page, EMPTY, "/channels/diagnostics");
  await expect(main).toContainText("Още няма свързани системи");
  await expect(main).toContainText("Карта и системи. Не е свързано.");
  await expect(main).not.toContainText("Няма грешки.");
  await page.goto(`${EMPTY}/channels/scripts`);
  await expect(main).toContainText("Още никой скрипт не изпраща данни.");
});

for (const width of [375, 768, 1440]) {
  test(`${width}px: each message says what it is by sign and word, red is only for alarms, and old ones wait folded`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.clock.install();
    await login(page, "", "/channels/alerts");
    const feed = (await (await page.request.get("/api/channels/alerts")).json()) as ChannelView;
    const old = { ...feed.items[0]!, id: "notify/old", nodeId: undefined, title: "Аларма от миналата седмица", occurredAt: new Date(Date.now() - 7 * 86_400_000).toISOString() };
    const rows = page.locator("[data-look]");
    await expect(page.locator('[data-look="alarm"]')).toHaveCount(2);
    await expect(rows.first()).toHaveAttribute("data-look", "alarm"); // over a newer warning
    await expect(page.locator("[data-alarms]")).toHaveText("2 аларми · съобщения от последните 12 часа");
    await expect(page.locator("[data-alarms-scope]")).toContainText("2 алармени съобщения от последните 12 часа");
    await expect(page.locator("[data-alarms-scope]")).toContainText(/предупреждени[ея] в списъка/);
    await expect(page.locator('[data-look="warning"]')).toContainText("Внимание");
    await page.route("**/api/channels/alerts", (route) => route.fulfill({ json: { ...feed, items: [...feed.items, old] } }));
    await page.clock.runFor(31_000);
    const archive = page.locator("[data-old]");
    await expect(archive).toContainText("История: решени и по-стари от 12 часа 1");
    await expect(page.getByText(old.title)).toBeHidden();
    await expect(page.locator("[data-alarms]")).toHaveText("2 аларми · съобщения от последните 12 часа");
    await archive.locator("summary").click();
    await expect(archive.locator('[data-look="past"]')).toContainText("Минало");
    for (const channel of ["alerts", "scripts", "diagnostics", "reports", "learning"]) {
      if (channel !== "alerts") await page.goto(`/channels/${channel}`);
      await expect(rows.first()).toBeVisible();
      expect(await overflow(page), channel).toBe(0);
      if (channel === "reports" || channel === "learning") await expect(page.locator('[data-look="alarm"], [data-look="warning"]')).toHaveCount(0);
      await page.screenshot({ path: `test-results/shots/channel-${channel}-${width}.png`, fullPage: true });
    }
  });
}
