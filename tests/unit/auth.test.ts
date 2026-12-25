import { beforeEach, describe, expect, it } from "vitest";
import { safeNextPath } from "@/lib/next-path";
import { openDb } from "@/server/db";
import { parseEnv } from "@/server/env";
import { LOGIN_LIMIT, LOGIN_WINDOW_MS, LoginLimiter, clientKey } from "@/server/rate-limit";
import { SESSION_IDLE_MS, SESSION_MAX_AGE_MS, Sessions } from "@/server/sessions";

const PASSWORD = "unit-test-only-password";
let db: ReturnType<typeof openDb>;
beforeEach(() => { db = openDb(":memory:"); });

describe("sessions", () => {
  it("accepts its own token and nothing else", () => {
    const s = new Sessions(db, PASSWORD);
    const token = s.create();
    expect(s.verify(token)).toBe(true);
    expect(s.verify(`${token}x`)).toBe(false);
    expect(s.verify(undefined)).toBe(false);
    expect(s.verify("a".repeat(5000))).toBe(false);
  });

  it("never stores the token itself", () => {
    const token = new Sessions(db, PASSWORD).create();
    expect(JSON.stringify(db.prepare("SELECT * FROM sessions").all())).not.toContain(token);
  });

  it("ends at once on logout and on a password change", () => {
    const s = new Sessions(db, PASSWORD);
    const [a, b] = [s.create(), s.create()];
    s.destroy(a);
    expect(s.verify(a)).toBe(false);
    expect(s.verify(b)).toBe(true);
    expect(new Sessions(db, "a-different-password").verify(b)).toBe(false);
  });

  it("expires when idle and at the absolute limit even if used", () => {
    const s = new Sessions(db, PASSWORD);
    expect(s.verify(s.create(0), SESSION_IDLE_MS)).toBe(false);
    const busy = s.create(0);
    const step = SESSION_IDLE_MS / 2;
    for (let t = step; t < SESSION_MAX_AGE_MS; t += step) expect(s.verify(busy, t)).toBe(true);
    expect(s.verify(busy, SESSION_MAX_AGE_MS)).toBe(false);
  });

  it("binds the CSRF token to one session", () => {
    const s = new Sessions(db, PASSWORD);
    const [a, b] = [s.create(), s.create()];
    expect(s.checkCsrf(a, s.csrfToken(a))).toBe(true);
    expect(s.checkCsrf(a, s.csrfToken(b))).toBe(false);
    expect(s.checkCsrf(a, null)).toBe(false);
  });
});

describe("login limiter", () => {
  it("blocks after the limit, per client, and reopens after the window", () => {
    const limiter = new LoginLimiter(db);
    for (let i = 0; i < LOGIN_LIMIT; i++) expect(limiter.take("a", 1000).allowed).toBe(true);
    expect(limiter.take("a", 1000)).toEqual({ allowed: false, retryAfterMs: LOGIN_WINDOW_MS });
    expect(limiter.take("b", 1000).allowed).toBe(true);
    expect(limiter.take("a", 1000 + LOGIN_WINDOW_MS).allowed).toBe(true);
  });

  it("ignores addresses the visitor wrote into X-Forwarded-For", () => {
    expect(clientKey("1.1.1.1, 203.0.113.9", 1)).toBe("203.0.113.9");
    expect(clientKey("6.6.6.6, 203.0.113.9", 1)).toBe("203.0.113.9");
    expect(clientKey("6.6.6.6, 203.0.113.9, 10.0.0.2", 2)).toBe("203.0.113.9");
    expect(clientKey("203.0.113.9", 0)).toBe("direct");
    expect(clientKey(null, 1)).toBe("direct");
  });

  it("treats one IPv6 /64 as one client", () => {
    expect(clientKey("2001:db8:1:2::1", 1)).toBe(clientKey("2001:0db8:1:2:ffff:1:2:3", 1));
    expect(clientKey("2001:db8:1:3::1", 1)).not.toBe(clientKey("2001:db8:1:2::1", 1));
    expect(clientKey("::ffff:203.0.113.9", 1)).toBe("203.0.113.9");
  });
});

describe("settings", () => {
  const good = { LIVEOS_ORIGIN: "https://live.example.test/", LIVEOS_PASSWORD: PASSWORD };

  it("defaults to live, not to sample data", () => {
    expect(parseEnv(good)).toMatchObject({ LIVEOS_DATA_MODE: "live", LIVEOS_ORIGIN: "https://live.example.test" });
  });

  it("refuses a short password without printing it", () => {
    expect(() => parseEnv({ ...good, LIVEOS_PASSWORD: "hunter2" })).toThrow(/LIVEOS_PASSWORD/);
    expect(() => parseEnv({ ...good, LIVEOS_PASSWORD: "hunter2" })).not.toThrow(/hunter2/);
  });

  it("refuses an address without a key, and plain http on a public host", () => {
    expect(() => parseEnv({ ...good, ARCHESTRA_STATUS_URL: "https://a.test" })).toThrow(/ARCHESTRA_READ_KEY/);
    const bad = ["http://a.test/x", "http://8.8.8.8/x", "http://100.128.0.1/", "ftp://10.0.0.1/", "https://u:p@a.test/"];
    for (const url of bad) {
      expect(() => parseEnv({ ...good, ARCHESTRA_STATUS_URL: url, ARCHESTRA_READ_KEY: "k" })).toThrow(/ARCHESTRA_STATUS_URL/);
    }
    for (const url of ["https://a.test/x", "http://100.64.1.2:8080/x", "http://192.168.1.4/"]) {
      expect(() => parseEnv({ ...good, ARCHESTRA_STATUS_URL: url, ARCHESTRA_READ_KEY: "k" })).not.toThrow();
    }
  });
});

describe("return path after login", () => {
  it("stays on this site", () => {
    expect(safeNextPath("/?node=brain")).toBe("/?node=brain");
    for (const bad of ["//evil.test", "/\\evil.test", "https://evil.test", "javascript:alert(1)", "/\t/evil.test", "/.//evil.test", "/api/status", undefined, ["/"]]) {
      expect(safeNextPath(bad)).toBe("/");
    }
  });
});
