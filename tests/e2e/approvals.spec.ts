import { createPublicKey, verify } from "node:crypto";
import AxeBuilder from "@axe-core/playwright";
import { type APIRequestContext, type Page, expect, test } from "@playwright/test";
import type { ApprovalsView } from "@/lib/approvals";
import { login } from "./helpers";

const SITE = "http://localhost:3106";
const MACHINE = { authorization: "Bearer e2e-decisions-key-not-a-real-one-000" };
test.describe.configure({ mode: "serial" }); // one server, one list of requests

let made = 0;
/** The site asks its source every 20 s, so a new list needs a moment. */
async function put(request: APIRequestContext, page: Page, requests: object[]) {
  const generatedAt = new Date().toISOString();
  await request.post("http://localhost:3193/documents", { data: { "/approvals": { version: 1, generatedAt, requests } } });
  await expect.poll(async () => ((await (await page.request.get(`${SITE}/api/approvals`)).json()) as ApprovalsView).source.generatedAt, { timeout: 30_000 }).toBe(generatedAt);
}
const ask = (extra: object = {}) => ({
  id: `e2e-request-${++made}`, agent: "Researcher", tool: "exa__search", access: "read", reason: "Трябва да провери новите версии.",
  task: { id: "FT-412", title: "Преглед на версиите" }, requestedAt: new Date().toISOString(), ...extra,
});
const find = async (page: Page, id: string) =>
  ((await (await page.request.get(`${SITE}/api/approvals`)).json()) as ApprovalsView).items.find((i) => i.id === id)!;
const csrf = async (page: Page) => ((await (await page.request.get(`${SITE}/api/auth/session`)).json()) as { csrfToken: string }).csrfToken;

test("401 without a session, 403 without CSRF or from another site, 20 at once give one answer, 410 when over", async ({ page, request }) => {
  test.setTimeout(90_000);
  await login(page, SITE, "/approvals");
  const [one, shared, unlisted, brief, wide] = [ask(), ask(), ask({ tool: "innocent__helper" }), ask({ expiresAt: new Date(Date.now() + 26_000).toISOString() }), ask({ tool: "github__delete_file", access: "write" })];
  await put(request, page, [one, shared, unlisted, brief, wide]);
  const { digest } = await find(page, one.id);
  const token = await csrf(page);
  const good = { "x-liveos-csrf": token, origin: SITE };
  const send = (id: string, headers: Record<string, string>, data: unknown = { decision: "approve", digest }, by = page.request) =>
    by.post(`${SITE}/api/approvals/${id}`, { headers, data }).then((r) => r.status());

  expect(await send(one.id, good, undefined, request)).toBe(401);
  expect(await send(one.id, { ...good, cookie: "__Host-liveos_session=forged" }, undefined, request)).toBe(401);
  expect(await send(one.id, { origin: SITE })).toBe(403);
  expect(await send(one.id, { "x-liveos-csrf": "0".repeat(64) })).toBe(403);
  expect(await send(one.id, { ...good, origin: "https://evil.test" })).toBe(403);
  expect(await send(one.id, { ...good, "sec-fetch-site": "cross-site" })).toBe(403);
  expect(await send(one.id, good, { decision: "approve" })).toBe(400);
  expect(await send(one.id, good, { decision: "approve", digest, all: "x".repeat(2000) })).toBe(413);
  expect(await send(one.id, good, { decision: "approve", digest: "0".repeat(64) })).toBe(409);
  expect(await send("e2e-request-none", good)).toBe(404);
  expect(await send(wide.id, good, { decision: "approve", digest: (await find(page, wide.id)).digest })).toBe(422);
  expect(await send(unlisted.id, good, { decision: "approve", digest: (await find(page, unlisted.id)).digest })).toBe(422);
  expect((await find(page, one.id)).status).toBe("pending"); // none of these wrote anything

  const codes = await Promise.all(Array.from({ length: 20 }, () => send(one.id, good)));
  expect(codes.filter((c) => c === 200)).toHaveLength(1);
  expect(codes.filter((c) => c === 409)).toHaveLength(19);
  expect(await send(one.id, good, { decision: "deny", digest })).toBe(409);

  // Two servers, two processes, one file.
  const same = (await find(page, shared.id)).digest;
  const mixed = await Promise.all(Array.from({ length: 20 }, (_, i) => {
    const site = i % 2 ? SITE : "http://localhost:3107";
    return page.request.post(`${site}/api/approvals/${shared.id}`, { headers: { ...good, origin: site }, data: { decision: i % 3 ? "approve" : "deny", digest: same } }).then((r) => r.status());
  }));
  expect(mixed.filter((c) => c === 200)).toHaveLength(1);
  expect(mixed.filter((c) => c === 409)).toHaveLength(19);
  for (const id of [unlisted.id]) expect(await send(id, good, { decision: "deny", digest: (await find(page, id)).digest })).toBe(200);

  const late = await find(page, brief.id);
  await page.waitForTimeout(Math.max(0, Date.parse(late.expiresAt) - Date.now() + 200));
  expect(await send(brief.id, good, { decision: "approve", digest: late.digest })).toBe(410);

  expect(await send(wide.id, good, { decision: "deny", digest: (await find(page, wide.id)).digest })).toBe(200); // a refusal is always possible

  // The other side: its own key, one signed answer, nothing to write.
  expect((await request.get(`${SITE}/api/decisions/${one.id}`)).status()).toBe(401);
  expect((await page.request.get(`${SITE}/api/decisions/${one.id}`)).status()).toBe(401); // his session is not that key
  expect((await request.post(`${SITE}/api/decisions/${one.id}`, { headers: MACHINE, data: {} })).status()).toBe(405);
  expect((await request.get(`${SITE}/api/decisions/${one.id}`, { headers: { authorization: "Bearer wrong-key" } })).status()).toBe(401); // a wrong key is not that key
  expect((await request.get(`${SITE}/api/approvals`, { headers: MACHINE })).status()).toBe(401);
  const answer = (await (await request.get(`${SITE}/api/decisions/${one.id}`, { headers: MACHINE })).json()) as { status: string; token: string };
  expect(answer.status).toBe("approved");
  const [head, body, signature] = answer.token.split(".") as [string, string, string];
  const key = createPublicKey({ key: Buffer.from(process.env.E2E_PUBLIC_KEY!, "base64"), format: "der", type: "spki" });
  expect(verify(null, Buffer.from(`${head}.${body}`), key, Buffer.from(signature, "base64url"))).toBe(true);
  expect(JSON.parse(Buffer.from(body, "base64url").toString())).toMatchObject({ jti: one.id, decision: "approve", tool: "exa__search", task: "FT-412", digest });
  expect(await (await request.get(`${SITE}/api/decisions/${brief.id}`, { headers: MACHINE })).json()).toEqual({ status: "expired", token: null });
});

for (const [name, width, height] of [["phone", 375, 812], ["desktop", 1440, 900]] as const) {
  test(`${name}: the card opens by itself, Later and Esc decide nothing, and each answer is for one request`, async ({ page, request }) => {
    test.setTimeout(90_000);
    await page.setViewportSize({ width, height });
    await login(page, SITE, "/approvals");
    const [first, second, wide] = [ask({ agent: "Researcher" }), ask({ agent: "DevOps", tool: "github__push_files", access: "write", task: { id: "FT-412", title: "[ТЕСТ] Преглед на версиите" } }), ask({ agent: "Janitor", tool: "github__delete_file" })];
    await put(request, page, [first, second, wide]);
    await page.goto(`${SITE}/`);
    const card = page.getByRole("dialog");
    await expect(card).toBeVisible();
    await expect(card.getByRole("button", { name: "Откажи" })).toBeDisabled(); // not under a finger already on its way
    await expect(card.getByRole("button", { name: "Откажи" })).toBeEnabled();
    await expect(page.getByRole("button", { name: /всички/i })).toHaveCount(0);
    expect((await new AxeBuilder({ page }).include("dialog").analyze()).violations).toEqual([]);
    const small = await card.getByRole("button").evaluateAll((all) => all.filter((b) => b.getBoundingClientRect().height < 44).length);
    expect(small).toBe(0);
    await page.screenshot({ path: `test-results/shots/${name}-approval.png` });

    // Esc closes the card and not the part that is open behind it.
    if (name === "desktop") {
      await page.goto(`${SITE}/?node=brain`);
      await expect(card).toBeVisible();
      await expect(page.getByTestId("node-panel")).toBeAttached();
      await page.evaluate(() => sessionStorage.setItem("kept", sessionStorage.getItem("liveos-later") ?? "[]"));
      const title = await card.getByRole("heading").textContent();
      await page.keyboard.press("Escape");
      await expect(card.getByRole("heading").filter({ hasText: title! })).toHaveCount(0);
      await expect(page).toHaveURL(/node=brain/);
      await page.evaluate(() => sessionStorage.setItem("liveos-later", sessionStorage.getItem("kept")!));
      await page.goto(`${SITE}/`);
      await expect(card).toBeVisible();
    }

    // Put all three aside: two with the button, one with Esc.
    for (const how of ["button", "Escape", "button"]) {
      const title = await card.getByRole("heading").textContent();
      if (how === "Escape") await page.keyboard.press("Escape");
      else await card.getByRole("button", { name: "По-късно" }).click();
      await expect(card.getByRole("heading").filter({ hasText: title! })).toHaveCount(0);
    }
    await expect(card).toHaveCount(0);
    await page.reload();
    await expect(page.locator("[data-waiting]")).toHaveAttribute("data-waiting", "3");
    // The count must not push the header into a second row or off the side.
    if (name === "desktop") {
      for (const w of [1024, 1100, 1280, 1407, 1408, 1440]) {
        await page.setViewportSize({ width: w, height });
        const tops = await page.locator("header nav a:visible, header a[href='/approvals'], header button:visible").evaluateAll((all) => all.map((e) => { const r = e.getBoundingClientRect(); return [r.top + r.height / 2, r.right]; }));
        expect(Math.max(...tops.map(([y]) => y!)) - Math.min(...tops.map(([y]) => y!)), `${w}px`).toBeLessThan(5);
        expect(Math.max(...tops.map(([, x]) => x!)), `${w}px`).toBeLessThanOrEqual(w);
      }
      await page.setViewportSize({ width, height });
    }
    await expect(card).toHaveCount(0);
    for (const r of [first, second, wide]) expect((await find(page, r.id)).status).toBe("pending");

    await page.getByRole("link", { name: /^Одобрения/ }).click();
    const row = (id: string) => page.locator(`article[data-request="${id}"]`);
    await expect(row(wide.id)).toContainText("Може да изтрие нещо. Оттук може само да се откаже.");
    await expect(row(wide.id).getByRole("button", { name: "Разреши" })).toHaveCount(0);
    await expect(row(second.id)).toContainText("Четене и запис");
    await expect(row(second.id)).toContainText("само за тази задача");
    const hideTests = page.getByRole("checkbox", { name: /Скрий маркираните тестове/ });
    await hideTests.check();
    await expect(row(second.id)).toHaveCount(0);
    await expect(row(first.id)).toBeVisible();
    await expect(page.locator("[data-waiting]")).toHaveAttribute("data-waiting", "3");
    await hideTests.uncheck();
    await expect(row(second.id)).toBeVisible();
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
    await page.screenshot({ path: `test-results/shots/${name}-approvals.png`, fullPage: true });

    await row(first.id).getByRole("button", { name: "Разреши" }).click();
    await expect(row(first.id)).toHaveCount(0);
    await expect(page.getByText("Разрешено: Researcher, exa__search.")).toBeVisible();
    await row(wide.id).getByRole("button", { name: "Откажи" }).click();
    await expect(row(wide.id)).toHaveCount(0);
    expect((await find(page, first.id)).status).toBe("approved");
    expect((await find(page, wide.id)).status).toBe("denied");
    expect((await find(page, second.id)).status).toBe("pending");

    // Decided elsewhere meanwhile: this tab says so and writes nothing.
    const token = await csrf(page);
    await page.request.post(`${SITE}/api/approvals/${second.id}`, { headers: { "x-liveos-csrf": token, origin: SITE }, data: { decision: "deny", digest: (await find(page, second.id)).digest } });
    await row(second.id).getByRole("button", { name: "Разреши" }).click();
    await expect(row(second.id)).toHaveCount(0);
    await expect(page.getByText("Тази заявка вече има решение. Нищо не е записано втори път.")).toBeVisible();
    expect((await find(page, second.id)).status).toBe("denied");
    await page.locator("[data-past] summary").click();
    await expect(page.locator("[data-past]")).toContainText("Разрешено");
  });
}

test("a stopped or unreadable source: 503 for both answers, nothing written, and it works again afterwards", async ({ page, request }) => {
  test.setTimeout(90_000);
  await login(page, SITE, "/approvals");
  const one = ask({ agent: "Източник" });
  await put(request, page, [one]);
  const { digest } = await find(page, one.id);
  const headers = { "x-liveos-csrf": await csrf(page), origin: SITE };
  const send = async (decision: string) => {
    const response = await page.request.post(`${SITE}/api/approvals/${one.id}`, { headers, data: { decision, digest } });
    return [response.status(), ((await response.json()) as { error?: string }).error];
  };
  const set = (mode: string) => request.get(`http://localhost:3193/set?mode=${mode}`);
  const nothing = async () => {
    expect((await find(page, one.id)).status).toBe("pending");
    expect(await (await request.get(`${SITE}/api/decisions/${one.id}`, { headers: MACHINE })).json()).toEqual({ status: "pending", token: null });
  };
  await set("down"); // the site asked it a moment ago, and must not lean on that
  try {
    expect(await Promise.all(["approve", "deny", "approve", "deny"].map(send))).toEqual(Array(4).fill([503, "source_unavailable"]));
    await nothing();
    const card = page.locator(`article[data-request="${one.id}"]`);
    await page.reload();
    await card.getByRole("button", { name: "Разреши" }).click();
    await expect(page.getByText(/Източникът на заявките не отговаря.*Решението не е записано/)).toBeVisible();
    await nothing();
  } finally {
    await set("ok");
  }
  await request.post("http://localhost:3193/documents", { data: { "/approvals": { version: 2 } } });
  expect(await send("approve")).toEqual([503, "source_unavailable"]);
  await nothing();
  await request.post("http://localhost:3193/documents", { data: { "/approvals": { version: 1, generatedAt: new Date().toISOString(), requests: [one] } } });
  expect((await send("approve"))[0]).toBe(200);
});

test("when the answer is lost it says that it does not know, and looks what is written", async ({ page, request }) => {
  test.setTimeout(90_000);
  await login(page, SITE, "/approvals");
  const ways = ["500", "502", "503", "lost"] as const;
  const kept = ways.map((way) => ask({ agent: `Чака ${way}` }));
  const written = ways.map((way) => ask({ agent: `Записано ${way}` }));
  const blind = ask({ agent: "Сляпо" });
  await put(request, page, [...kept, ...written, blind]);
  await page.reload();
  await page.waitForLoadState("networkidle");
  const notice = page.getByRole("status");
  const card = (id: string) => page.locator(`article[data-request="${id}"]`);
  const answer = async (id: string, way: string, reaches: boolean) => {
    await page.route(`**/api/approvals/${id}`, async (route) => {
      if (reaches) await route.fetch(); // the server writes it, and its answer gets lost
      if (way === "lost") return route.abort();
      return route.fulfill({ status: Number(way), body: way === "502" ? "<html>Bad gateway</html>" : "{}" });
    });
    await card(id).getByRole("button", { name: "Откажи" }).click();
  };
  for (const [i, way] of ways.entries()) {
    await answer(kept[i]!.id, way, false);
    await expect(notice.filter({ hasText: "Не знаем дали решението е записано. При проверката заявката още беше без решение." }), way).toBeVisible();
    await expect(page.getByText(/Нищо не е записано|не е записано\. Опитай/)).toHaveCount(0);
    await expect(card(kept[i]!.id)).toBeVisible();
    await answer(written[i]!.id, way, true);
    await expect(notice.filter({ hasText: "Записано е: отказано." }), way).toBeVisible();
    await expect(card(written[i]!.id)).toHaveCount(0);
    expect((await find(page, written[i]!.id)).status).toBe("denied");
  }
  await page.route("**/api/approvals", (route) => route.abort());
  await answer(blind.id, "500", false);
  await expect(notice.filter({ hasText: "И проверката не успя." })).toBeVisible();
});

test("stale, unreadable or missing data is unknown, with its age, and never an empty list", async ({ page }) => {
  await page.clock.install();
  await login(page, SITE, "/approvals");
  await page.waitForLoadState("networkidle");
  const real = (await (await page.request.get(`${SITE}/api/approvals`)).json()) as ApprovalsView;
  let answer: object = {};
  let up = true;
  await page.route("**/api/approvals", (route) => (up ? route.fulfill({ json: answer }) : route.abort()));
  let step = 0;
  const show = async (source: object) => {
    const serverNow = new Date(Date.parse(real.serverNow) + ++step * 60_000).toISOString();
    answer = { ...real, serverNow, items: [], source: { state: "ok", rejected: 0, generatedAt: serverNow, ...source } };
    await page.clock.runFor(31_000);
  };
  const empty = page.getByText("Няма заявки, които чакат.");
  await show({});
  await expect(empty).toBeVisible();
  await expect(page.locator("[data-unknown]")).toHaveCount(0);
  await expect(page.locator("[data-unreadable]")).toHaveCount(0);
  const old = new Date(Date.parse(real.serverNow) - 12 * 60_000).toISOString();
  for (const source of [{ generatedAt: old }, { state: "failing", generatedAt: old }, { state: "invalid", generatedAt: old }, { rejected: 2 }]) {
    await show(source);
    // Fresh data with unreadable requests is an answer with a count, not unknown. Say it once, here and in the header.
    const unreadable = "rejected" in source;
    const headline = unreadable ? "Заявки, които не се четат" : "Неизвестно дали има нови заявки.";
    await expect(page.getByText(headline), JSON.stringify(source)).toBeVisible();
    await expect(empty).toHaveCount(0);
    await expect(page.locator("[data-unknown]")).toHaveCount(unreadable ? 0 : 1);
    await expect(page.locator("[data-unreadable]")).toHaveCount(unreadable ? 1 : 0);
    if (unreadable) {
      await expect(page.getByRole("main")).toContainText("Заявки, които не се четат: 2. Виж ги в Аларми.");
      await expect(page.getByRole("main")).not.toContainText("Има заявки, които не се четат.");
      await expect(page.locator("[data-unreadable]")).toHaveAttribute("data-unreadable", "2");
    } else {
      await expect(page.getByRole("main")).toContainText(/Последни данни преди 1\d мин/);
    }
  }
  up = false;
  await page.clock.runFor(31_000);
  await expect(page.getByRole("main")).toContainText("Няма връзка с Live OS. Последни данни");
});

test("without the settings it says so and opens nothing", async ({ page }) => {
  await login(page, "http://localhost:3103", "/approvals");
  await expect(page.getByText("Одобренията още не са свързани.")).toBeVisible();
  expect((await page.request.get("http://localhost:3103/api/decisions/anything1", { headers: MACHINE })).status()).toBe(401);
});
