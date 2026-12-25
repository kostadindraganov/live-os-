import { randomUUID } from "node:crypto";
import { afterEach, expect, it, vi } from "vitest";
import { syncInbox } from "../../ops/approval-surfaces.mts";

afterEach(() => { vi.unstubAllGlobals(); });
for (const surface of ["alarms", "nod", "openmausbot"] as const) it(`${surface}: single delivery; no clearing on partial reads; retire on decision`, async () => {
  const c = { origin: "https://desk.invalid", surface, owner: "lab", read: randomUUID() };
  const id = "notify-inbox01";
  const card = { id, expiresAt: new Date(Date.now() + 5000).toISOString() };
  let data = { pending: [card, card], complete: true };
  const loads = vi.fn(async () => Response.json(data));vi.stubGlobal("fetch", loads);
  const ids = new Set<string>();const sent: string[] = [];
  const sink = { owner: "lab", private: true, delivered: async () => [...ids], upsert: async (k: string, v: { url: string }) => { ids.add(k);sent.push(v.url); }, retire: async (k: string) => { ids.delete(k); } };
  await expect(syncInbox(c, { ...sink, owner: "unknown" })).rejects.toThrow();
  await expect(syncInbox(c, { ...sink, private: false })).rejects.toThrow();
  expect(loads).not.toHaveBeenCalled();
  await syncInbox(c, sink);await syncInbox(c, sink);
  expect(sent).toEqual([`https://desk.invalid/inbox/${surface}?request=${id}`]);
  data = { pending: [], complete: false };await syncInbox(c, sink); expect(ids.size).toBe(1);
  data.complete = true;await syncInbox(c, sink); expect(ids.size).toBe(0);
});

it("same text, distinct Notify decisions: a pending card cannot suppress an older notice", async () => {
  const { readEvents } = await import("../../collector/readers.mts");
  const { FeedKeeper } = await import("@/server/keepers");
  const { dedupe } = await import("@/lib/dedupe");
  const generatedAt = new Date().toISOString();
  const items = readEvents(["recent", "previous"].map((id) => ({ id, ts: generatedAt, title: "Решение", type: "approval_request" })));
  const feed = new FeedKeeper();feed.ingest({ version: 1, generatedAt, items });
  expect(dedupe(feed.items).filter((i) => i.id !== "notify/recent").map((i) => i.id)).toEqual(["notify/previous"]);
});
