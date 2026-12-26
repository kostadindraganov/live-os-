import AxeBuilder from "@axe-core/playwright";
import { type Page, expect, test } from "@playwright/test";
import type { StorageView } from "@/lib/storage";
import { login } from "./helpers";

/** The panel against docs/STORAGE.md. What the server lets through has its own tests. */
const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
type Summary = StorageView["summary"];
const view = (nodeId: string, summary: Partial<Summary>, groups: StorageView["groups"] = []): StorageView => ({
  nodeId, mode: "live", serverNow: ago(0), groups,
  summary: { status: "ok", reason: null, about: "Как работи.", source: "Източник", checkedAt: ago(1), count: null, unit: "записи", sizeBytes: null, capacityBytes: null, updatedAt: null,
    missing: { sizeBytes: "Няма измерен размер за целия списък.", updatedAt: "Няма потвърдена последна промяна." }, ...summary },
});
const list = (name: string, items: StorageView["groups"][number]["items"], extra: Partial<StorageView["groups"][number]> = {}) =>
  ({ name, count: items.length, status: "ok" as const, reason: null, categories: [], items, ...extra });
async function answer(page: Page, views: StorageView[]) {
  await page.route("**/api/storage?*", (route) => {
    const id = new URL(route.request().url()).searchParams.get("nodeId");
    const found = views.find((v) => v.nodeId === id);
    return found ? route.fulfill({ json: found }) : route.fulfill({ status: 500, json: {} });
  });
}
const panel = (page: Page) => page.getByTestId("node-panel");
const healthy = async (page: Page, shot: string) => {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBe(0);
  const { violations } = await new AxeBuilder({ page }).include('[data-testid="node-panel"]').analyze();
  expect(violations.map((v) => `${v.id}: ${v.nodes[0]?.html}`)).toEqual([]);
  await panel(page).screenshot({ path: `test-results/shots/storage-${shot}.png` });
};

for (const width of [375, 1440]) test(`${width}px: the summary comes first, what is inside is one press deeper, and a part opens its own detail`, async ({ page }) => {
  await page.setViewportSize({ width, height: 900 });
  const graphs = ["engineering", "agent-work", ...Array.from({ length: 14 }, (_, i) => `граф-${i}`)];
  await answer(page, [
    view("omnigraph", { count: 16, unit: "графове", updatedAt: ago(90), missing: { sizeBytes: "Няма измерен размер за целия списък." } },
      [list("Графове", graphs.map((name, i) => ({ name, count: 1200 + i, countUnit: "nodes" as const, nodeId: i ? undefined : "omnigraph/store/1" })))]),
    view("proxmox", { count: 3, unit: "хранилища", sizeBytes: 1.5e12, capacityBytes: 6e12 }, [
      list("Споделени", [{ name: "nas", category: "nfs", sizeBytes: 1e12, capacityBytes: 4e12, availability: "online" }]),
      list("amd", [{ name: "local", category: "dir", sizeBytes: 0, capacityBytes: 1e12 }, { name: "fast", category: "zfs", availability: "offline" }], { categories: [{ name: "dir", count: 1 }, { name: "zfs", count: 1 }] }),
    ]),
  ]);
  await login(page, "", "/?node=proxmox");
  const store = panel(page).locator("[data-storage]");
  await expect(store).toContainText("1,5 TB от 6 TB");
  await expect(store).toContainText("преди 1 мин");
  await expect(store.getByText("local")).toBeHidden();
  await store.locator('[data-store="amd"] summary').click();
  await expect(store.getByText("0 KB от 1 TB")).toBeVisible(); // a measured zero is a zero
  await expect(store.getByText("zfs · недостъпно")).toBeVisible();
  await expect(store.getByRole("list", { name: "Категории" })).toContainText("dir 1");
  await healthy(page, `proxmox-${width}`);

  await page.goto("/?node=omnigraph");
  await expect(store).toContainText("Графове");
  await store.locator('[data-store="Графове"] summary').click();
  await expect(store.locator('[data-store] li')).toHaveCount(12);
  await store.getByRole("button", { name: "Покажи още 4" }).click();
  await expect(store.locator('[data-store] li')).toHaveCount(16);
  await healthy(page, `omnigraph-${width}`);
});

test("what cannot be read says why, never zero, and the parts known from the map stay", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 800 });
  await answer(page, [
    view("brain", { status: "unreadable", unit: "банки", reason: "Списъкът с банки не е достъпен през този вход на Hindsight." }),
    view("corpus", { status: "partial", unit: "колекции", reason: "Колекциите не се четат през този достъп до Corpus." }, [
      list("Колекции", [], { count: null, status: "unreadable", reason: "Колекциите не се четат през този достъп до Corpus." }), list("Таблици", [{ name: "docs", count: 23, countUnit: "rows" }])]),
    view("vault", { count: 3, unit: "записи", status: "partial", reason: "Някои имена липсват или не са безопасни за показване." }, [
      list("Сейф", [{ name: "GitHub", category: "github_app" }, { name: "Mail", category: "api_key" }], { count: 3, status: "partial", categories: [{ name: "github_app", count: 1 }, { name: "api_key", count: 1 }] })]),
  ]);
  await login(page, "", "/?node=brain");
  const store = panel(page).locator("[data-storage]");
  await expect(store).toContainText("Списъкът с банки не е достъпен");
  await expect(store.locator("dd").first()).toHaveText("Не се чете");
  await panel(page).getByRole("heading", { name: /^Хранилища/ }).click();
  await expect(panel(page).getByRole("button", { name: /Hindsight/ })).toBeVisible();
  await healthy(page, "brain-375");

  await page.goto("/?node=corpus");
  await expect(store.locator('[data-store="Колекции"]')).toContainText("Брой: не се чете");
  await expect(store.locator('[data-store="Колекции"] summary')).toHaveCount(0); // nothing to open, so no button
  await store.locator('[data-store="Таблици"] summary').click();
  await expect(store.getByText("редове: 23")).toBeVisible();
  await healthy(page, "corpus-375");

  await page.goto("/?node=vault");
  await store.locator('[data-store="Сейф"] summary').click();
  await expect(store.getByText("GitHub", { exact: true })).toBeVisible();
  await healthy(page, "vault-375");

  // The answer itself failed: it is said, and the plain list is there.
  await page.goto("/?node=register");
  await expect(panel(page)).toContainText("Подробностите за хранилището не се заредиха");
  await expect(panel(page).getByRole("heading", { name: /^Хранилища/ })).toBeVisible();
});

test("asks the real address, and a part that holds nothing does not ask at all", async ({ page }) => {
  const asked: string[] = [];
  page.on("request", (r) => { if (r.url().includes("/api/storage")) asked.push(r.url()); });
  await login(page, "", "/?node=register");
  await expect(panel(page).locator('[data-storage="unreadable"]')).toContainText("Не се чете");
  expect(asked.length).toBeGreaterThan(0);
  asked.length = 0;
  await page.goto("/?node=ninerouter");
  await expect(panel(page)).toBeVisible();
  await page.waitForTimeout(500);
  expect(asked).toEqual([]);
});
