import { expect, test } from "@playwright/test";
import { login } from "./helpers";

const now = new Date().toISOString();
// Baalda as it really reads: folders and direct counts only. Personal is one number,
// and no note title may ever reach this panel.
const baalda = {
  nodeId: "baalda", mode: "live", serverNow: now,
  summary: {
    status: "ok", reason: null,
    about: "Виждаш само папки и броя на бележките пряко в тях. Личната папка показва само общ брой.",
    source: "Baalda · Archestra", checkedAt: now,
    count: 71, unit: "бележки", sizeBytes: null, capacityBytes: null, updatedAt: null,
    missing: { sizeBytes: "Няма измерен размер за целия списък.", updatedAt: "Няма потвърдена последна промяна." },
  },
  groups: [{
    name: "kokikillara", count: 71, status: "ok", reason: null,
    categories: [
      { name: "Factory", count: 2 }, { name: "Factory/Research", count: 17 },
      { name: "Templates", count: 18 }, { name: "Dashboards", count: 6 },
      { name: "Personal", count: 6 }, { name: "В корена", count: 2 },
    ],
    items: [
      { name: "Factory/Research", count: 17, countUnit: "notes" },
      { name: "Templates", count: 18, countUnit: "notes" },
      { name: "Personal", count: 6, countUnit: "notes" },
    ],
  }],
};
const brain = {
  nodeId: "brain", mode: "live", serverNow: now,
  summary: {
    status: "unreadable", reason: "Списъкът с банки не е достъпен през този вход на Hindsight.",
    about: "Всяка банка пази отделна памет. Списъкът не включва спомени или инструкции.",
    source: "Brain · Hindsight", checkedAt: now,
    count: null, unit: "банки", sizeBytes: null, capacityBytes: null, updatedAt: null,
    missing: { count: "Списъкът с банки не е достъпен през този вход на Hindsight." },
  },
  groups: [],
};

test("a storage opens with its summary first, then what is inside, on a phone", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.route("**/api/storage?*", (route) => {
    const id = new URL(route.request().url()).searchParams.get("nodeId");
    return route.fulfill({ json: id === "brain" ? brain : baalda });
  });
  await login(page, "", "/?node=baalda");
  const panel = page.locator("[data-storage]");
  await expect(panel).toHaveAttribute("data-storage", "ok");
  await expect(panel).toContainText("Чете се");
  await expect(panel).toContainText("71 бележки");
  await expect(panel).toContainText("Няма измерен размер");
  await expect(panel).toContainText("Baalda · Archestra");
  await expect(panel).toContainText("Проверено");
  // Inside stays folded until he asks, then folders and counts only.
  const group = panel.locator("[data-storage-group]");
  await expect(group.getByText("Factory/Research").first()).toBeHidden();
  await group.locator("summary").click();
  await expect(group).toContainText("Factory/Research");
  await expect(group).toContainText("17 бележки");
  await expect(group).toContainText("Personal");
  await expect(group).toContainText("6 бележки");
  await expect(panel).not.toContainText("PRIVATE-TITLE");
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
  await page.screenshot({ path: "test-results/shots/storage-375.png", fullPage: true });

  // What cannot be read says so, with the reason, and invents no zero.
  await page.goto("/?node=brain");
  const unread = page.locator("[data-storage]");
  await expect(unread).toHaveAttribute("data-storage", "unreadable");
  await expect(unread).toContainText("Не се чете");
  await expect(unread).toContainText("Списъкът с банки не е достъпен");
  await expect(unread).not.toContainText("0 банки");
});
