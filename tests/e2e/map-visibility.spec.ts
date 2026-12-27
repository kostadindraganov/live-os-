import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { login, openProfile } from "./helpers";

const site = "http://localhost:3127";
const source = "http://localhost:3197";

test("375px: only map systems have switches, choices survive a new session, hidden problems and factory agents stay reachable", async ({ page, request, browser }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  const now = new Date().toISOString();
  const row = (id: string, extra = {}) => ({ id, label: id, kind: "system", state: "ok", observedAt: now, ...extra });
  const nodes = [row("archestra"), row("nod", { state: "blocked" }), row("openmausbot", { state: "stopped" }),
    row("brain", { state: "stopped" }), row("trueforge", { state: "stopped", power: "stopped", garageId: "trueforge" }),
    row("client/qm", { kind: "client", label: "QM" }), row("factory/codeden", { factory: "codeden", label: "kokimoto-SF" }),
    row("factory/unassigned", { factory: "unassigned", label: "Кодери по машини" }),
    ...Array.from({ length: 50 }, (_, i) => row(`worker-${i}`, { kind: "agent", label: `Тест ${i}`,
      factory: i < 10 ? "codeden" : "unassigned", parentId: i < 10 ? "factory/codeden" : "factory/unassigned" }))];
  const links = ["trueforge", "client/qm", "nod", "factory/codeden"].map((to) => ({ from: "archestra", to }));
  await request.post(`${source}/documents`, { data: { "/status": { version: 1, generatedAt: now, nodes, links, removed: ["register"] } } });
  const url = `${site}/api/map-visibility`;
  expect((await request.post(url, { data: { nodeId: "nod", visible: false } })).status()).toBe(401);
  await login(page, site);
  expect((await page.request.post(url, { data: { nodeId: "nod", visible: false } })).status()).toBe(403);
  const refusals = await page.evaluate(async () => {
    const { csrfToken } = await (await fetch("/api/auth/session")).json();
    return Promise.all(["brain", "factory/unassigned", "worker-0", "missing"].map(async (nodeId) => (await fetch("/api/map-visibility", {
      method: "POST", headers: { "content-type": "application/json", "x-liveos-csrf": csrfToken }, body: JSON.stringify({ nodeId, visible: false }),
    })).status));
  });
  expect(refusals).toEqual([403, 403, 403, 403]);
  const building = (id: string) => page.locator(`[data-node="${id}"]`);
  for (const id of ["brain", "register", "nod"]) await expect(building(id)).toHaveAttribute("data-state", "blocked");
  await expect(building("openmausbot")).toHaveAttribute("data-state", "stopped");
  await expect(building("openmausbot").locator(".bld")).toHaveAttribute("data-active", "false");
  await expect(page.locator("#garage-open")).toHaveText(/1$/);
  await expect(building("vault")).toHaveCount(0);
  const settings = async () => {
    await openProfile(page);
    await page.getByRole("button", { name: /Настройки.*картата/ }).click();
    await expect(page.getByTestId("map-settings")).toBeVisible();
  };
  const toggle = async (name: string) => {
    const button = page.getByRole("switch", { name, exact: true });
    const prev = await button.isChecked();
    const response = page.waitForResponse(url);
    await button.click();
    expect((await response).status()).toBe(200);
    await expect(button).toBeChecked({ checked: !prev });
  };
  await settings();
  await expect(page.getByRole("switch")).toHaveCount(6);
  await expect(page.getByRole("switch", { name: /Кодери|Тест|Brain|Archestra/ })).toHaveCount(0);
  await expect(page.getByRole("switch", { name: "Сейф" })).not.toBeChecked();
  for (const name of ["Nod", "OpenMausBot", "TrueForge", "kokimoto-SF", "QM"]) await toggle(name);
  await toggle("Сейф");
  await expect(page.getByTestId("map-settings")).toContainText("Скрити: 5");
  const audit = await new AxeBuilder({ page }).include("#profile-menu").analyze();
  expect(audit.violations.map((v) => v.id)).toEqual([]);
  await page.screenshot({ path: "test-results/shots/visibility-375.png" });
  await page.keyboard.press("Escape");
  await expect(building("vault")).toBeVisible();
  for (const id of ["nod", "openmausbot", "factory/codeden", "client/qm"]) await expect(building(id)).toHaveCount(0);
  await expect(page.locator(".map-layer-narrow [data-link]")).toHaveCount(0);
  await expect(page.locator("#garage-open")).toHaveText(/0$/);
  await expect(page.locator('[data-critical="3"]')).toHaveCount(1);
  await page.locator("#coding-open").click();
  await expect(page.locator("[data-coding-agent]")).toHaveCount(50);
  await page.getByRole("searchbox").fill("Тест 0");
  await expect(page.locator('[data-coding-agent="worker-0"]')).toBeVisible();
  await page.keyboard.press("Escape");
  await building("factory/unassigned").click();
  await expect(page.locator("[data-coding-agent]")).toHaveCount(40);
  await page.getByRole("searchbox").fill("Тест 0");
  await page.locator('[data-coding-agent="worker-0"]').click();
  await expect(page.getByTestId("coding-facts")).toContainText("Не се чете");
  const other = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  try {
    await login(other, site);
    await expect(other.locator('[data-node="nod"], [data-node="factory/codeden"]')).toHaveCount(0);
    await expect(other.locator("#garage-open")).toHaveText(/0$/);
  } finally { await other.close(); }
  await page.goto(`${site}/channels/alerts`);
  const hidden = page.getByRole("region", { name: "Проблеми в скрити системи" });
  await expect(hidden).toContainText("Nod · Скрита от картата");
  await hidden.getByRole("button", { name: "Покажи" }).click();
  await expect(hidden).toHaveCount(0);
  await page.goto(site);
  await expect(building("nod")).toHaveAttribute("data-state", "blocked");
  await settings();
  await toggle("TrueForge");
  await expect(page.locator("#garage-open")).toHaveText(/1$/);
  await page.getByRole("button", { name: "Върни по подразбиране" }).click();
  await expect(page.getByTestId("map-settings")).toContainText("Скрити: 1");
  await page.keyboard.press("Escape");
  await expect(building("factory/codeden")).toBeVisible();
  await expect(building("vault")).toHaveCount(0);
});
