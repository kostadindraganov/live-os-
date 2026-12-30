import { expect, test } from "@playwright/test";
import { login } from "./helpers";

test("Observability keeps eleven old problems out of the two recent ones until expanded", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.route("**/api/activity", async (route) => {
    const response = await route.fetch();
    const at = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString();
    const call = { from: "actions", result: "failed", what: "Ползва инструмент" };
    const events = [
      { ...call, id: "call/1", at: at(1), who: "ops-scripts", why: "Няма credential за този MCP" },
      { ...call, id: "call/2", at: at(2) },
      { ...call, id: "call/3", at: at(3), result: "allowed" },
      ...Array.from({ length: 11 }, (_, i) => ({ ...call, id: `call/${10 + i}`, at: at(72 + i) })),
    ];
    await route.fulfill({ response, json: { ...await response.json(), events } });
  });
  await login(page, "", "/?node=archestra");
  const log = page.locator('[data-part="log"]');
  const rows = log.locator("[data-event]");
  const older = log.getByRole("button", { name: "Стари проблеми: 11" });
  await log.locator("summary").click();
  await expect(log.getByTitle("Групи проблеми през последните 24 часа")).toHaveText("2");
  await expect(older).toHaveAttribute("aria-expanded", "false");
  await expect(rows).toHaveCount(2);
  await expect(rows.first()).toContainText("ops-scripts");
  await expect(rows.nth(1)).toContainText("Не се знае кой");
  await older.click();
  await expect(older).toHaveAttribute("aria-expanded", "true");
  await expect(log.locator("ul").first().locator("[data-event]")).toHaveCount(2);
  await expect(log.locator("ul").last().locator("[data-event]")).toHaveCount(11);
  await older.click();
  await expect(rows).toHaveCount(2);
  const problems = log.getByRole("button", { name: "Само проблемите" });
  const all = log.getByRole("button", { name: "Покажи всичко (14)" });
  await expect(problems).toHaveAttribute("aria-pressed", "true");
  await expect(all).toHaveAttribute("aria-pressed", "false");
  await all.click();
  await expect(problems).toHaveAttribute("aria-pressed", "false");
  await expect(all).toHaveAttribute("aria-pressed", "true");
  await expect(rows).toHaveCount(14);
  await log.getByRole("button", { name: "Само проблемите" }).click();
  await expect(rows).toHaveCount(2);
});

test("groups failed calls without losing their IDs or treating another agent as proof of full access", async ({ page }) => {
  let stale = false;
  await page.route("**/api/activity", async (route) => {
    const response = await route.fetch();
    const at = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
    const readAt = at(stale ? 5 : 1);
    const sights = [
      { id: "actions", state: "ok", scope: "admin", readAt },
      { id: "guardrails", state: "ok", scope: "unknown", readAt, facts: [{ label: "Различни агенти", value: "3" }] },
    ];
    const wrapper = { from: "actions", result: "failed", who: "Admin", what: "Ползва run_tool от archestra", why: "Не е намерено" };
    const events = [1, 2].flatMap((n) => {
      const when = at(n);
      return [{ ...wrapper, at: when, id: `call/w${n}` }, { ...wrapper, at: when, id: `call/i${n}`, what: "Ползва get_task_by_ticket_id от Kaneo" }];
    });
    events.push({ ...wrapper, id: "call/v", at: at(3), why: "Грешни параметри" });
    await route.fulfill({ response, json: { ...await response.json(), events, sights } });
  });
  await login(page, "", "/?node=archestra");
  const log = page.locator('[data-part="log"]');
  await log.locator("summary").click();
  await expect(log).toContainText("Извиквания на инструменти: всички агенти");
  await expect(log.locator('[data-gap="guardrails"]')).toContainText("вижда и други агенти, пълен обхват не е доказан");
  await expect(log.getByTitle("Групи проблеми през последните 24 часа")).toHaveText("2");
  await expect(log.locator("[data-event]")).toHaveCount(2);
  await expect(log.locator("[data-event]").first()).toContainText("2 пъти");
  await expect(log.locator("[data-event]").first().locator('[data-actions="event:call/i1"]')).toHaveCount(1);
  await log.getByRole("button", { name: "Покажи всичко (5)" }).click();
  await expect(log.locator("[data-event]")).toHaveCount(5);
  await expect(log.locator('[data-actions="event:call/w1"]')).toHaveCount(1);
  stale = true;
  await page.reload();
  await log.locator("summary").click();
  await expect(log.locator('[data-gap="actions"]')).toContainText("неизвестен обхват");
  await expect(log.locator('[data-gap="guardrails"]')).toContainText("неизвестен обхват");
  await expect(log).not.toContainText("всички агенти");
});

test("Observability shows thirteen unnamed non_success checks as one row with first and last times", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  const now = Date.now();
  const events = Array.from({ length: 13 }, (_, i) => ({
    id: `consult/check-${i}`, from: "guardrails", at: new Date(now - (i + 1) * 60_000).toISOString(),
    what: "Проверка от Guardrails", result: "suspicious", why: "Проверката не завърши (non_success).",
  }));
  await page.route("**/api/activity", async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...await response.json(), events } });
  });
  await login(page, "", "/?node=archestra");
  const log = page.locator('[data-part="log"]');
  await log.locator("summary").click();
  const rows = log.locator("[data-event]");
  await expect(log.getByTitle("Групи проблеми през последните 24 часа")).toHaveText("1");
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText("13 пъти");
  await expect(rows).toContainText("Не се знае кой");
  const times = rows.locator("[data-event-range] time");
  await expect(times.nth(0)).toHaveAttribute("datetime", events.at(-1)!.at);
  await expect(times.nth(1)).toHaveAttribute("datetime", events[0]!.at);
  await expect(rows.locator('[data-actions="event:consult/check-0"]')).toHaveCount(1);
  await log.getByRole("button", { name: "Покажи всичко (13)" }).click();
  await expect(rows).toHaveCount(13);
  await expect(rows.locator('[data-actions="event:consult/check-12"]')).toHaveCount(1);
});
