import { expect, test } from "@playwright/test";
import type { StorageView } from "@/lib/storage";
import { login } from "./helpers";

const oldText = "QA243 old Proxmox catalogue";
const newText = "QA243 new Brain catalogue";

function view(nodeId: string, about: string): StorageView {
  const now = new Date().toISOString();
  return {
    nodeId, mode: "live", serverNow: now, groups: [],
    summary: { status: "ok", reason: null, about, source: "QA243", checkedAt: now,
      count: 1, unit: "записи", sizeBytes: null, capacityBytes: null, updatedAt: null, missing: {} },
  };
}

function gate() {
  let open!: () => void;
  const promise = new Promise<void>((resolve) => { open = resolve; });
  return { promise, open };
}

// Both selections happen in the same hydrated page; a full reload would hide the bug.
test("switching panels drops a loaded catalogue while the next catalogue is pending", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const brainPending = gate();
  const brainRequested = gate();
  await page.route("**/api/storage?*", async (route) => {
    const id = new URL(route.request().url()).searchParams.get("nodeId");
    if (id === "proxmox") return route.fulfill({ json: view(id, oldText) });
    if (id === "brain") {
      brainRequested.open();
      await brainPending.promise;
      return route.fulfill({ json: view(id, newText) });
    }
    return route.continue();
  });
  try {
    await login(page);
    await page.locator('[data-node="proxmox"]').click();
    const panel = page.getByTestId("node-panel");
    await expect(panel).toContainText(oldText);
    await page.locator('[data-node="brain"]').click();
    await brainRequested.promise;
    await expect(panel.getByRole("heading", { name: "Brain", exact: true })).toBeVisible();
    await expect(panel).not.toContainText(oldText);
    await expect(panel).not.toContainText(newText);
    const loading = panel.getByRole("status").filter({ hasText: "Чета какво има вътре…" });
    await expect(loading).toBeVisible();
    brainPending.open();
    await expect(panel).toContainText(newText);
    await expect(panel).not.toContainText(oldText);
    await expect(loading).toBeHidden();
  } finally { brainPending.open(); }
});

test("a late response for the previous panel cannot overwrite the selected panel", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const oldPending = gate();
  const oldRequested = gate();
  const oldReleased = gate();
  await page.route("**/api/storage?*", async (route) => {
    const id = new URL(route.request().url()).searchParams.get("nodeId");
    if (id === "proxmox") {
      oldRequested.open();
      await oldPending.promise;
      try { await route.fulfill({ json: view(id, oldText) }); } catch { /* browser may have aborted the old fetch */ }
      oldReleased.open();
      return;
    }
    if (id === "brain") return route.fulfill({ json: view(id, newText) });
    return route.continue();
  });
  try {
    await login(page);
    await page.locator('[data-node="proxmox"]').click();
    await oldRequested.promise;
    await page.locator('[data-node="brain"]').click();
    const panel = page.getByTestId("node-panel");
    await expect(panel.getByRole("heading", { name: "Brain", exact: true })).toBeVisible();
    await expect(panel).toContainText(newText);
    oldPending.open();
    await oldReleased.promise;
    await expect(panel).toContainText(newText);
    await expect(panel).not.toContainText(oldText);
  } finally { oldPending.open(); }
});
