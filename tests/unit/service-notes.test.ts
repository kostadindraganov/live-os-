import { expect, it } from "vitest";
import type { GraphRow } from "@/lib/omnigraph";
import { catalogueNote, partialRead } from "@/lib/service-notes";
import type { StorageView } from "@/lib/storage";

const now = Date.parse("2026-12-29T10:00:00Z");

function graphs(): GraphRow[] {
  return [
    { id: "agent-work", counts: { nodes: 25, edges: 12 }, writes: { today: 1, week: 2, last: { at: new Date(now - 60_000).toISOString() } } },
    { id: "archive", counts: { nodes: 0, edges: 0 }, writes: { today: 0, week: 0, last: { at: new Date(now - 15 * 86_400_000).toISOString() } } },
  ];
}

function view(rows: GraphRow[]): StorageView {
  return {
    summary: { status: "ok" },
    graphStats: { checkedAt: new Date(now).toISOString(), responseMs: 20, graphs: rows },
  } as StorageView;
}

it("does not mark a healthy live service partial solely for an old empty archive graph", () => {
  expect(catalogueNote("omnigraph", view(graphs()), now)).toBeUndefined();
});

it("still names genuinely incomplete measurements", () => {
  const rows = graphs();
  rows[0]!.writes!.partialWeek = true;
  expect(catalogueNote("omnigraph", view(rows), now)).toBe("Част от измерванията липсват.");
});

it("partialRead flags unreadable counts next to a green state, and stays silent when all read", () => {
  expect(partialRead("brain", { summary: { status: "ok" } } as StorageView, now, [{ label: "Памет", value: "Не се чете" }])).toBe("Отговаря частично: част от числата не се четат.");
  expect(partialRead("brain", { summary: { status: "ok" } } as StorageView, now, [{ label: "Памет", value: "12 329" }])).toBeUndefined();
  expect(partialRead("brain", undefined, now, undefined)).toBeUndefined();
});
