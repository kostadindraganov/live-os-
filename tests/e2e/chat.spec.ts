import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import { resolve } from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { login } from "./helpers";

// Real production build and SDK. The only upstream is a loopback fixture, never a live agent.
const base = "http://localhost:3116";
const agentId = crypto.randomUUID();
const modelId = crypto.randomUUID();
const upstreamContext = crypto.randomUUID();
let mode: "stream" | "final" | "wrong-model" | "approval" | "formatted" = "stream";
let release: (() => void) | undefined;
let app: ChildProcess;
let submissions: { method: string; continued: boolean }[] = [];
const upstream = createServer(async (req, res) => {
  const json = (body: unknown) => { res.writeHead(200, { "Content-Type": "application/json" }); res.end(JSON.stringify(body)); };
  if (req.url === `/api/agents/${agentId}`) return json({
    id: agentId, modelId, agentType: "agent", runtime: null, autoRouterId: null, modelPoolId: null,
    resolvedLlmModelName: mode === "wrong-model" ? "Free" : "Workers",
  });
  if (req.url === `/v2/a2a/${agentId}/.well-known/agent-card.json`) return json({ capabilities: { streaming: mode !== "final" && mode !== "formatted" } });
  if (req.url !== `/v2/a2a/${agentId}` || req.method !== "POST" || req.headers["a2a-version"] !== "1.0") {
    res.writeHead(404); res.end(); return;
  }
  let raw = "";
  for await (const c of req) raw += c;
  const { method, id, params } = JSON.parse(raw);
  submissions.push({ method, continued: params.message.contextId === upstreamContext });
  const envelope = (result: object) => ({ jsonrpc: "2.0", id, result });
  if (mode === "final" || mode === "formatted") {
    const text = mode === "final" ? "Само финален отговор."
      : "## План\n**Опиши** [проблема](https://example.invalid)\n![схема](https://example.invalid/chart) <b>текст</b>";
    return json(envelope({ message: { contextId: upstreamContext, role: "ROLE_AGENT", parts: [{ text }] } }));
  }
  res.writeHead(200, { "Content-Type": "text/event-stream" });
  const frame = (data: object) => res.write(`data: ${JSON.stringify(envelope(data))}\n\n`);
  const status = (state: string) => frame({ statusUpdate: { contextId: upstreamContext, status: { state: `TASK_STATE_${state}` } } });
  const text = (value: string, lastChunk = false) => frame({ artifactUpdate: {
    contextId: upstreamContext, artifact: { name: "agent-response", parts: [{ text: value }] }, lastChunk,
  } });
  if (mode === "approval") { status("INPUT_REQUIRED"); res.end(); return; }
  status("WORKING");
  text("Междинен служебен текст");
  release = () => {
    text("Проверката завърши.", true);
    status("COMPLETED");
    res.end();
  };
});

test.beforeAll(async () => {
  upstream.listen(0, "127.0.0.1");
  await once(upstream, "listening");
  const address = upstream.address();
  if (!address || typeof address === "string") throw new Error("Missing fixture");
  app = spawn(process.execPath, ["server.js"], {
    cwd: resolve(".next/standalone"), stdio: "ignore",
    env: {
      NODE_ENV: "production", PORT: "3116", HOSTNAME: "127.0.0.1", LIVEOS_DATA_MODE: "live", LIVEOS_ORIGIN: base,
      LIVEOS_DB_PATH: resolve("test-results", `chat-${Date.now()}.db`), LIVEOS_PASSWORD: process.env.E2E_PASSWORD,
      ARCHESTRA_WORKERS_URL: `http://127.0.0.1:${address.port}/v2/a2a/${agentId}`,
      ARCHESTRA_WORKERS_KEY: crypto.randomUUID(), ARCHESTRA_WORKERS_MODEL_ID: modelId,
    },
  });
  await expect.poll(() => fetch(`${base}/api/health`).then((r) => r.ok).catch(() => false), { timeout: 15_000 }).toBe(true);
});

test.beforeEach(() => { mode = "stream"; submissions = []; release = undefined; });
test.afterEach(() => { release?.(); });
test.afterAll(async () => {
  upstream.closeAllConnections();
  upstream.close();
  if (app && app.exitCode === null) { app.kill(); await once(app, "exit"); }
});

test("chat is unavailable without server configuration and never invents an answer in sample mode", async ({ page }) => {
  await login(page, "", "/chat");
  await expect(page.getByRole("heading", { name: "Чатът не е свързан" })).toBeVisible();
  await expect(page.getByRole("textbox")).toHaveCount(0);
  expect(submissions).toHaveLength(0);
});

for (const [width, height] of [[375, 812], [768, 1024], [1440, 900]] as const) {
  test(`${width}px: real SDK, live progress, one authoritative answer, then a final-only follow-up`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    const outside: string[] = [];
    page.on("request", (r) => { if (new URL(r.url()).origin !== base) outside.push(r.resourceType()); });
    await login(page, base, "/chat");
    await page.waitForLoadState("networkidle");
    const box = page.getByRole("textbox", { name: "Съобщение" });
    const log = page.getByRole("log");
    await page.screenshot({ path: `test-results/shots/chat-${width}-start.png` });
    await page.getByRole("button", { name: "Как да опиша проблем ясно?" }).click();
    await expect(page.getByText(/При излизане от чата или презареждане/)).toBeVisible();
    await expect(box).toBeFocused();
    expect(submissions).toHaveLength(0);
    await page.getByRole("button", { name: "Изпрати" }).click();
    await expect(page.getByText("Получавам отговора…")).toBeVisible();
    await expect(log).not.toContainText("Междинен служебен текст");
    await expect(log).not.toContainText("Проверката завърши.");
    release!(); release = undefined;
    await expect(log.getByText("Проверката завърши.")).toHaveCount(1);
    mode = "final";
    await box.fill("А след това?");
    await box.press("Enter");
    await expect(log.getByText("Само финален отговор.")).toHaveCount(1);
    expect(submissions).toEqual([{ method: "SendStreamingMessage", continued: false }, { method: "SendMessage", continued: true }]);
    expect(outside).toEqual([]);
    const layout = await page.evaluate(() => ({
      overflow: document.documentElement.scrollWidth - innerWidth,
      tooSmall: [...document.querySelectorAll("main button,textarea")].some((el) => {
        const rect = el.getBoundingClientRect();
        return rect.width < 44 || rect.height < 44 || parseFloat(getComputedStyle(el).fontSize) < 16;
      }),
    }));
    expect(layout).toEqual({ overflow: 0, tooSmall: false });
    await expect.poll(() => page.evaluate(() => {
      const bar = document.querySelector("nav")!;
      const limit = getComputedStyle(bar).position === "fixed" ? bar.getBoundingClientRect().top : innerHeight;
      return document.querySelector("main button[type=submit]")!.getBoundingClientRect().bottom <= limit;
    })).toBe(true);
    const { violations } = await new AxeBuilder({ page }).analyze();
    expect(violations.map((v) => v.id)).toEqual([]);
    await page.screenshot({ path: `test-results/shots/chat-${width}-answer.png` });
    await page.getByRole("button", { name: "Нов разговор" }).click();
    await expect(log.getByRole("article")).toHaveCount(0);
    await expect(box).toBeFocused();
  });
}

test("wrong combo refuses the message before submission", async ({ page }) => {
  mode = "wrong-model";
  await login(page, base, "/chat");
  await page.getByRole("textbox").fill("Тест");
  await page.getByRole("button", { name: "Изпрати" }).click();
  await expect(page.getByRole("log")).toContainText("Не успях да потвърдя Workers");
  await expect(page.getByRole("textbox")).toHaveValue("Тест");
  expect(submissions).toHaveLength(0);
});

test("human approval is never sent automatically", async ({ page }) => {
  mode = "approval";
  await login(page, base, "/chat");
  await page.getByRole("textbox").fill("Тест");
  await page.getByRole("button", { name: "Изпрати" }).click();
  await expect(page.getByRole("log")).toContainText("Нищо не е одобрено");
  expect(submissions).toHaveLength(1);
});

test("stopping the wait ignores a late answer and never starts another task", async ({ page }) => {
  await login(page, base, "/chat");
  await page.getByRole("textbox").fill("Тест");
  await page.getByRole("button", { name: "Изпрати" }).click();
  await expect(page.getByText("Получавам отговора…")).toBeVisible();
  await page.getByRole("button", { name: "Спри изчакването" }).click();
  release!(); release = undefined;
  await expect(page.getByRole("log")).toContainText("Спря да чакаш");
  await expect(page.getByRole("textbox")).toHaveValue("");
  await page.waitForLoadState("networkidle");
  await expect(page.getByRole("log")).not.toContainText("Проверката завърши.");
  expect(submissions).toHaveLength(1);
});

for (const status of [400, 403, 409, 429, 503]) {
  test(`local ${status}: keep the exact draft, including on starting over`, async ({ page }) => {
    await login(page, base, "/chat");
    let attempts = 0;
    const sdkErrors: string[] = [];
    page.on("console", (entry) => { if (entry.text().includes("Agent execution failed")) sdkErrors.push(entry.type()); });
    await page.route("**/api/chat", (route) => { attempts++; return route.fulfill({ status, json: { error: "refused" } }); });
    const draft = "  Първи ред\nВтори ред  ";
    const box = page.getByRole("textbox");
    await box.fill(draft);
    await box.press("Enter");
    await expect(page.getByRole("log")).toContainText("Състояние");
    await expect(page.getByRole("log")).not.toContainText("Първи ред");
    await expect(box).toBeEditable();
    await expect(box).toHaveValue(draft);
    await page.getByRole("button", { name: "Нов разговор" }).click();
    await expect(box).toHaveValue(draft);
    expect(attempts).toBe(status === 403 ? 2 : 1);
    expect(submissions).toHaveLength(0);
    expect(sdkErrors).toEqual([]);
  });
}

test("a key-shaped agent name gets a clear explanation and never enters the transcript", async ({ page }) => {
  await login(page, base, "/chat");
  const box = page.getByRole("textbox");
  const text = "Защо спря archestra-agent-summarizer?";
  await box.fill(text);
  await box.press("Enter");
  await expect(page.getByRole("log")).toContainText("прилича на ключ");
  await expect(page.getByRole("log")).not.toContainText(text);
  await expect(box).toHaveValue(text);
  expect(submissions).toHaveLength(0);
});

test("an interrupted submission does not requeue the draft", async ({ page }) => {
  await login(page, base, "/chat");
  let attempts = 0;
  await page.route("**/api/chat", (route) => { attempts++; return route.abort(); });
  const box = page.getByRole("textbox");
  await box.fill("Може да е започнало");
  await box.press("Enter");
  await expect(page.getByRole("log")).toContainText("Провери в Archestra");
  await expect(box).toHaveValue("");
  expect(attempts).toBe(1);
});

test("a second tab signs in: refresh once, submit to Workers once, render only safe text", async ({ page, context }) => {
  mode = "formatted";
  await login(page, base, "/chat");
  const other = await context.newPage();
  await context.clearCookies();
  await login(other, base, "/chat");
  const statuses: number[] = [];
  let refreshes = 0;
  let remote = 0;
  page.on("response", (r) => {
    if (r.url() === `${base}/api/chat`) statuses.push(r.status());
    if (r.url() === `${base}/api/auth/session`) refreshes++;
  });
  await page.route("https://example.invalid/**", (route) => { remote++; return route.abort(); });
  const box = page.getByRole("textbox");
  await box.fill("Дай пример");
  await box.press("Enter");
  const log = page.getByRole("log");
  await expect(log.getByRole("heading", { name: "План" })).toBeVisible();
  await expect(log.locator("strong")).toHaveText("Опиши");
  await expect(log).toContainText("схема <b>текст</b>");
  await expect(log.locator("a,img,b")).toHaveCount(0);
  await expect(log.getByText("Дай пример")).toHaveCount(1);
  await expect(box).toHaveValue("");
  expect(remote).toBe(0);
  expect(refreshes).toBe(1);
  expect(statuses).toEqual([403, 200]);
  expect(submissions).toEqual([{ method: "SendMessage", continued: false }]);
});
