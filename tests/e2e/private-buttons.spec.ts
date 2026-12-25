import { createPrivateKey, randomUUID, sign } from "node:crypto";
import { test, expect } from "@playwright/test";
import type { ButtonSurface, CardList } from "@/lib/approval-buttons";
import { login, logout } from "./helpers";

const origin = "http://localhost:3109";
test("native buttons: login and CSRF pairing, direct Nod approval and OpenMausBot refusal retire all pending copies", async ({ page, request }) => {
  const stamp = new Date().toISOString();
  const task = { id: "752", title: "Преглед на версия" };
  const ids = ["notify-one", "notify-two"];
  await request.post("http://localhost:3194/documents", { data: {
    "/native-approvals": { version: 1, generatedAt: stamp, requests: ids.map((id) => ({ id, task, requestedAt: stamp,
      agent: "Reader", tool: "lab__view", access: "read", reason: "Проверка" })) },
    "/native-feed": { version: 1, generatedAt: stamp, work: { origin: "board", generatedAt: stamp,
      tasks: [{ ...task, status: "in_progress", lastActivityAt: stamp }] }, items: [
      { id: "notify/one", channel: "alerts", title: "История на първата", level: "attention", source: "Notify", occurredAt: stamp },
    ] },
  } });
  const post = async (surface: ButtonSurface, data?: string) => {
    const name = surface.toUpperCase();
    const payload = { surface, origin, private: true, actor: "lab-actor", chat: `lab-${name}`, at: Date.now(),
      ...(data ? { kind: "private_button", event: randomUUID(), data } : { kind: "sync" }) };
    const body = JSON.stringify(payload);
    const key = createPrivateKey({ key: Buffer.from(process.env[`E2E_${name}_SIGN`]!, "base64"), format: "der", type: "pkcs8" });
    const proof = sign(null, Buffer.from(`liveos-private-buttons-v1\n${body}`), key).toString("base64url");
    return request.post(`${origin}/api/approval-buttons/${surface}`, { headers: { "content-type": "application/json", "x-liveos-native-proof": proof }, data: body });
  };
  const sync = async (s: ButtonSurface): Promise<CardList> => {
    const r = await post(s); expect(r.status()).toBe(200); return r.json();
  };
  const endpoint = `${origin}/api/approval-links/nod`;
  expect((await request.post(endpoint, { data: {enabled:true} })).status()).toBe(401);
  await page.setViewportSize({ width: 375, height: 812 });
  await login(page,origin,"/approvals");
  expect((await page.request.post(endpoint,{headers: {origin},data:{enabled:true}})).status()).toBe(403);
  expect((await page.request.post(`${origin}/api/approval-buttons/nod`,{data:{}})).status()).toBe(401);
  expect((await sync("nod")).linked).toBe(false);
  await page.getByText("Бутони в личните чатове").click();
  for(const name of ["Nod", "OpenMausBot"]) {
    await page.getByRole("button",{name:`Включи ${name}`}).click();
    await expect(page.getByRole("button",{name:`Изключи ${name}`})).toBeVisible();
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBe(0);
  await page.screenshot({path:"test-results/shots/native-links-375.png"});
  const nod = await sync("nod"), maus = await sync("openmausbot");
  expect(nod.cards.map((c)=>c.id)).toEqual(ids);expect(maus.cards.map((c)=>c.id)).toEqual(ids);
  const first = nod.cards[0]!.buttons.find((b) => b.label === "Разреши")!.data;
  expect((await post("nod", first)).status()).toBe(200);
  expect((await post("nod", first)).status()).toBe(409);
  const remaining = await sync("openmausbot");
  expect(remaining.cards.map((c)=>c.id)).toEqual(["notify-two"]);
  const later = nod.cards[1]!.buttons.find((b) => b.label === "По-късно")!.data;
  const postponed = await post("nod", later);
  expect(postponed.status()).toBe(200);
  expect(await postponed.json()).toEqual({ id: "notify-two", result: "later" });
  expect((await sync("openmausbot")).cards.map((c) => c.id)).toEqual(["notify-two"]);
  const deny = remaining.cards[0]!.buttons.find((b) => b.label === "Откажи")!.data;
  expect((await post("openmausbot", deny)).status()).toBe(200);
  expect((await post("openmausbot", deny)).status()).toBe(409);
  expect((await sync("nod")).cards).toHaveLength(0);
  expect((await sync("openmausbot")).cards).toHaveLength(0);
  await page.evaluate(() => window.dispatchEvent(new Event("liveos:refresh")));
  await expect(page.getByText("Няма заявки, които чакат.")).toBeVisible();
  await page.goto(`${origin}/channels/alerts`);
  await expect(page.locator("[data-inbox]")).toHaveCount(0);
  await expect(page.getByText("История на първата")).toBeVisible();
  await logout(page);await expect(page).toHaveURL(/login/);
  expect((await sync("openmausbot")).linked).toBe(false);
});
