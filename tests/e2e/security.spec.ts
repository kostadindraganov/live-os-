import { readdirSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { login } from "./helpers";

/** Every page and route handler, found on disk, so a new one cannot be forgotten. */
const PUBLIC = new Set(["/login", "/api/health", "/api/auth/login"]);
const routes = readdirSync("src/app", { recursive: true, encoding: "utf8" })
  .filter((f) => /(^|\/)(page\.tsx|route\.ts)$/.test(f))
  .map((f) => ({
    api: f.endsWith("route.ts"),
    path: "/" + f.split("/").slice(0, -1).filter((p) => !p.startsWith("(")).join("/").replace("[channel]", "alerts"),
  }));

const INTERNAL = /archestra|hindsight|ninerouter|proxmox|omnigraph|Researcher|csrfToken/i;
const TRICKS: Record<string, string>[] = [
  {},
  { RSC: "1" },
  { RSC: "1", "Next-Router-Prefetch": "1" },
  { "x-middleware-subrequest": "proxy:proxy:proxy:proxy:proxy", "x-nonce": "x" },
  { cookie: "__Host-liveos_session=forged; liveos_session=forged" },
];

test("release gate: without a session every private address refuses and leaks nothing", async ({ request }) => {
  const guarded = routes.filter((r) => !PUBLIC.has(r.path));
  expect(guarded.length).toBeGreaterThanOrEqual(6);
  for (const { path, api } of guarded) {
    for (const headers of TRICKS) {
      for (const method of api ? ["GET", "POST", "PUT", "DELETE"] : ["GET"]) {
        let response = await request.fetch(path, { method, headers, maxRedirects: 0 });
        // Next.js itself first normalises RSC requests to "?_rsc". Follow only that hop.
        if (response.headers()["location"]?.startsWith(`${path}?_rsc`)) {
          response = await request.fetch(response.headers()["location"]!, { method, headers, maxRedirects: 0 });
        }
        const where = `${method} ${path} ${JSON.stringify(headers)}`;
        if (api) expect([401, 405], where).toContain(response.status());
        else if (headers.RSC && response.status() === 200) {
          // Client navigation gets the redirect inside the payload instead of a status code.
          // A prefetch carries only the names of route segments, so it must stay tiny.
          const payload = await response.text();
          if (headers["Next-Router-Prefetch"]) expect(payload.length, where).toBeLessThan(1000);
          else expect(payload, where).toMatch(/NEXT_REDIRECT;replace;\/login/);
        } else {
          expect([303, 307], where).toContain(response.status());
          expect(response.headers()["location"], where).toMatch(/^\/login(\?|$)/);
        }
        expect(await response.text(), where).not.toMatch(INTERNAL);
      }
    }
  }
});

test("the login page names no internal system", async ({ request }) => {
  const html = await (await request.get("/login")).text();
  expect(html).not.toMatch(/hindsight|ninerouter|proxmox|omnigraph|Researcher/i);
});

test("health is public and says nothing else", async ({ request }) => {
  expect(await (await request.get("/api/health")).json()).toEqual({ ok: true });
});

const attempt = (ip: string, headers: Record<string, string> = {}, password = "wrong-password-here") => ({
  data: { password },
  headers: { origin: "http://localhost:3101", "x-liveos-login": "1", "x-forwarded-for": ip, ...headers },
});

test("login refuses other origins and missing headers, even with the right password", async ({ request }) => {
  const good = process.env.E2E_PASSWORD!;
  const wrong: Record<string, string>[] = [{ origin: "https://evil.test" }, { origin: "null" }, { "x-liveos-login": "" }, { "sec-fetch-site": "cross-site" }];
  for (const headers of wrong) {
    const response = await request.post("/api/auth/login", attempt("198.51.100.1", headers, good));
    expect(response.status(), JSON.stringify(headers)).toBe(403);
    expect(response.headers()["set-cookie"]).toBeUndefined();
  }
});

test("the sixth attempt is refused, even with the right password and a forged address", async ({ request }) => {
  for (let i = 0; i < 5; i++) {
    expect((await request.post("/api/auth/login", attempt(`9.9.9.${i}, 198.51.100.7`))).status()).toBe(401);
  }
  const response = await request.post("/api/auth/login", attempt("9.9.9.99, 198.51.100.7", {}, process.env.E2E_PASSWORD));
  expect(response.status()).toBe(429);
  expect(Number(response.headers()["retry-after"])).toBeGreaterThan(0);
});

test("parallel guesses cannot pass the limit", async ({ request }) => {
  const codes = await Promise.all(
    Array.from({ length: 20 }, async () => (await request.post("/api/auth/login", attempt("198.51.100.8"))).status()),
  );
  expect(codes.filter((c) => c === 401)).toHaveLength(5);
});

test("oversized and malformed bodies are refused", async ({ request }) => {
  expect((await request.post("/api/auth/login", attempt("198.51.100.9", {}, "x".repeat(9000)))).status()).toBe(413);
  const { headers } = attempt("198.51.100.9");
  expect((await request.post("/api/auth/login", { headers, data: "{not json" })).status()).toBe(401);
});

test("cookie flags, security headers, CSRF and logout", async ({ page, context }) => {
  const violations: string[] = [];
  page.on("console", (m) => { if (m.type() === "error") violations.push(m.text()); });
  await login(page);

  const cookie = (await context.cookies()).find((c) => c.name === "__Host-liveos_session")!;
  expect(cookie).toMatchObject({ httpOnly: true, secure: true, sameSite: "Lax", path: "/" });

  const response = (await page.goto("/"))!;
  const headers = response.headers();
  expect(headers["content-security-policy"]).toMatch(/script-src 'self' 'nonce-[^']+' 'strict-dynamic';/);
  expect(headers["x-robots-tag"]).toContain("noindex");
  expect(headers["cache-control"]).toContain("no-store");
  expect(violations).toEqual([]);

  // Signed in, but no token: a write is refused and the session survives.
  const status = await page.evaluate(async () => (await fetch("/api/auth/logout", { method: "POST" })).status);
  expect(status).toBe(403);
  expect((await page.request.get("/api/status")).status()).toBe(200);

  await page.getByRole("button", { name: "Изход" }).click();
  await expect(page).toHaveURL(/\/login$/);
  // Replaying the stolen cookie after logout opens nothing.
  await context.addCookies([cookie]);
  expect((await page.request.get("/api/status")).status()).toBe(401);
});

test("login returns to the asked page and never leaves the site", async ({ page, context }) => {
  await login(page, "", "/channels/reports");
  await expect(page).toHaveURL(/\/channels\/reports$/);
  await context.clearCookies();
  await login(page, "", "/login?next=//evil.test");
  await expect(page).toHaveURL("http://localhost:3101/");
});
