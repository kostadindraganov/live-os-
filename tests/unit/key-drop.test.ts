import { describe, expect, it } from "vitest";
import { openDb } from "@/server/db";
import { KeyDrop } from "@/server/key-drop";

describe("key drop", () => {
  it("accepts once, claims once, then stays off", () => {
    const drop = new KeyDrop(openDb(":memory:"));
    expect(drop.drop("not a key")).toBe(false);
    expect(drop.drop("test-key-1234567890")).toBe(true);
    expect(drop.drop("other-key-123456789")).toBe(false);
    expect(drop.waiting()).toBe(true);
    expect(drop.claim()).toBe("test-key-1234567890");
    expect(drop.claim()).toBeNull();
    expect(drop.drop("third-key-123456789")).toBe(false);
  });
  it("an expired drop is deleted, never handed out", () => {
    const drop = new KeyDrop(openDb(":memory:"));
    const t0 = Date.now();
    expect(drop.drop("test-key-1234567890", t0)).toBe(true);
    expect(drop.claim(t0 + 61 * 60 * 1000)).toBeNull();
    expect(drop.waiting(t0 + 61 * 60 * 1000)).toBe(false);
  });
});
