import AxeBuilder from "@axe-core/playwright";
import { type Page, expect, test } from "@playwright/test";
import type { StatusView } from "@/lib/contract";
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
      list("amd", [{ name: "local", category: "dir", sizeBytes: 0, capacityBytes: 1e12 }, { name: "fast", category: "zfs", availability: "offline" }], { nodeId: "proxmox/host/amd", categories: [{ name: "dir", count: 1 }, { name: "zfs", count: 1 }] }),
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
  await expect(panel(page).getByRole("button", { name: /^(Отвори )?amd/ })).toHaveCount(1);
  await expect(store.getByRole("list", { name: "Категории" })).toContainText("dir 1");
  await healthy(page, `proxmox-${width}`);

  await page.goto("/?node=omnigraph");
  await expect(store).toContainText("Графове");
  await store.locator('[data-store="Графове"] summary').click();
  await expect(store.locator('[data-store] li')).toHaveCount(12);
  const search = store.getByRole("searchbox");
  await search.fill("гРАф-13");
  await expect(store.locator('[data-store] li')).toHaveCount(1);
  await expect(store).toContainText("граф-13");
  await search.clear();
  await store.getByRole("button", { name: "Следваща страница" }).click();
  await expect(store.locator('[data-store] li')).toHaveCount(4);
  await expect(store).toContainText("13–16 от 16");
  await expect(store).toContainText("граф-13");
  await store.getByRole("button", { name: "Предишна страница" }).click();
  await expect(store.locator('[data-store] li')).toHaveCount(12);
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
  await expect(panel(page)).toContainText("Отговаря");
  await expect(store).toContainText("Каталог: Не се чете");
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
  await expect(panel(page)).toContainText("Отговаря");
  await expect(panel(page)).toContainText("Списък с таблици: не се чете");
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

/** The real shape of `collector/baalda.mts`: a folder says only what is directly in it. */
const TOP: [string, number, [string, number][]?][] = [["Factory", 2, [["Research", 17], ["Prompting", 6], ["00-System", 4], ["Templates", 4], ["YouTube", 2],
  ["Image", 1], ["Inbox", 1], ["Runbooks", 1], ["SEO", 1], ["Archive", 0], ["Decisions-Drafts", 0], ["Handoffs", 0], ["Projects", 0]]], ["Templates", 18], ["Dashboards", 6], ["Personal", 6], ["В корена", 2]];
const VAULT = "baalda/vault/v1";
async function baalda(page: Page, broken = false) {
  await page.route("**/api/status", async (route) => {
    const response = await route.fetch();
    const status = await response.json() as StatusView;
    const pillar = status.nodes.find((n) => n.id === "baalda")!;
    const store = (id: string, parentId: string, label: string, notes?: number) => ({ ...pillar, id, parentId, label, kind: "store" as const, about: undefined, stats: [{ label: "Бележки", value: notes === undefined ? "Не се чете" : String(notes) }] });
    const nodes = [store(VAULT, "baalda", "kokikillara", 71), ...TOP.flatMap(([name, notes, inside], i) => [store(`baalda/folder/${i}`, VAULT, name, notes),
      ...(inside ?? []).map(([label, n], k) => store(`baalda/folder/${i}-${k}`, `baalda/folder/${i}`, label, broken && !k ? undefined : n))])];
    await route.fulfill({ response, json: { ...status, nodes: [...status.nodes.filter((n) => n.parentId !== "baalda"), ...nodes] } });
  });
  const items = TOP.flatMap(([name, n, inside]) => [{ name, count: n, countUnit: "notes" as const }, ...(inside ?? []).map(([label, k]) => ({ name: `${name}/${label}`, count: k, countUnit: "notes" as const }))]);
  await answer(page, [view("baalda", { count: 71, unit: "бележки" }, [list("kokikillara", items, { nodeId: VAULT, count: 71 })]), view(VAULT, { count: 71, unit: "бележки" }, [list("kokikillara", items, { nodeId: VAULT, count: 71 })])]);
}
/** The page comes with the status of the server. Ask again, as "Обнови сега" does, until the one above is in. */
const showFresh = (page: Page) => expect(async () => {
  await page.evaluate(() => window.dispatchEvent(new Event("liveos:refresh")));
  await expect(page.locator("[data-shelf]").first()).toBeVisible({ timeout: 1000 });
}).toPass();
const rows = (page: Page, inside: string) => page.locator(`${inside} > ul > li`).evaluateAll((all) => all.map((li) => `${li.getAttribute("data-shelf")} ${li.querySelector(".num")?.textContent ?? "?"}`));

for (const width of [375, 1440]) test(`${width}px: Baalda opens on its categories with counts, and folders open one level at a time`, async ({ page }) => {
  await page.setViewportSize({ width, height: 900 });
  await baalda(page);
  await login(page);
  await page.goto("/?node=baalda");
  await showFresh(page);
  const factory = panel(page).locator('[data-shelf="Factory"]');
  await expect(factory).toBeVisible();
  expect(await rows(page, '[data-store="kokikillara"]')).toEqual(["Factory 39", "Templates 18", "Dashboards 6", "Personal 6", "В корена 2"]);
  await expect(panel(page).locator('[data-shelf="Research"]')).toBeHidden();
  await expect(panel(page)).not.toContainText("Factory/Research");
  await factory.locator("summary").click();
  await expect(factory.getByText("Пряко тук")).toBeVisible();
  expect((await rows(page, '[data-shelf="Factory"] details > div')).slice(0, 3)).toEqual(["Research 17", "Prompting 6", "00-System 4"]);
  expect((await rows(page, '[data-shelf="Factory"] details > div')).slice(-4)).toEqual(["Archive 0", "Decisions-Drafts 0", "Handoffs 0", "Projects 0"]);
  await healthy(page, `baalda-${width}`);
  await factory.getByRole("button", { name: /^Research/ }).click();
  await expect(panel(page).getByRole("heading", { level: 2, name: "Research" })).toBeVisible();
});

test("a folder that was not counted makes its sum unknown, not smaller", async ({ page }) => {
  await baalda(page, true);
  await login(page);
  await page.goto("/?node=baalda");
  await showFresh(page);
  await expect(panel(page).locator('[data-shelf="Factory"] summary')).toContainText("не се чете");
  await expect(panel(page).locator('[data-shelf="Templates"]').first()).toBeVisible();
});

test("a Register base repeated in two lists has one focusable destination, count-only vault has no empty accordion", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await login(page);
  const status: StatusView = await (await page.request.get("/api/status")).json();
  const id = status.nodes.find((n) => n.parentId === "register" && n.kind === "store")!.id;
  const tables = Array.from({ length: 22 }, (_, i) => ({ name: `Таблица ${i}` }));
  const base = list("tasks", tables, { nodeId: id });
  await answer(page, [view("register", { count: 22, unit: "таблици" }, [base, base]),
    view("vault", { count: 2, unit: "записи", status: "partial", reason: "Записи с разрешени име и категория: 0 от 2." }, [list("Сейф", [], { count: 2 })])]);
  await page.goto("/?node=register");
  const store = panel(page).locator("[data-storage]");
  const summary = store.locator('[data-store="tasks"] summary');
  await expect(summary).toHaveCount(1);
  await summary.focus(); await page.keyboard.press("Enter");
  await expect(store.getByRole("button", { name: "Отвори tasks" })).toHaveCount(1);
  await store.getByRole("searchbox").fill("таблица 21");
  await expect(store.locator('[data-store="tasks"] li')).toHaveCount(1);
  await healthy(page, "register-qa-375");
  await page.goto("/?node=vault");
  await expect(store).toContainText("0 от 2");
  await expect(store).toContainText("Непрочетени полета: 2");
  await expect(store).toContainText("Каталог: Чете се частично");
  await expect(store.locator('[data-store="Сейф"] summary')).toHaveCount(0);
});

test("a catalogue that reads without a bank total does not answer in full", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 800 });
  await answer(page, [view("brain", { unit: "банки", reason: "Източникът не подава брой." }, [list("Банки", [], { count: null })])]);
  await login(page, "", "/?node=brain");
  await expect(panel(page).locator("[data-advisory]")).toContainText("Отговаря частично");
  await expect(panel(page).getByText("Отговаря", { exact: true })).toHaveCount(0);
  await healthy(page, "brain-partial-375");
});
