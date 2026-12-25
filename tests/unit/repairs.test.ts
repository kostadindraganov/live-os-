import { randomUUID } from "node:crypto";
import { afterEach, expect, it, vi } from "vitest";
import { openDb } from "@/server/db";
import { nodeIncident, requestRepair } from "@/server/repairs";
import type { NodeView } from "@/lib/contract";
const now = Date.now();
const node = (id: string, x: Partial<NodeView> = {}): NodeView => ({ id, label: id, kind: "system", parentId: null, state: "blocked", issues: 0, active: false, observedAt: new Date(now).toISOString(), blockedReason: "Спрял процес.", ...x });
const relay = { url: "https://example.invalid/repairs", key: randomUUID(), origin: "https://board.invalid" };
afterEach(() => { vi.unstubAllGlobals(); });

it("routes only fresh red incidents; security takes precedence over infrastructure rules", () => {
  expect(nodeIncident(node("coolify"), now)?.owner).toBe("Ops Watcher");
  expect(nodeIncident(node("proxmox"), now)?.owner).toBe("DevOps");
  expect(nodeIncident(node("ops", { kind: "script" }), now)?.owner).toBe("DevOps");
  expect(nodeIncident(node("archestra"), now)?.owner).toBe("Jarvis");
  expect(nodeIncident(node("a", { kind: "agent" }), now)?.owner).toBe("Jarvis");
  expect(nodeIncident(node("coolify", { blockedReason: "Проблем със сигурността" }), now)).toMatchObject({ owner: "Kostadin", approval: true });
  expect(nodeIncident(node("a"), now + 200000)).toBeNull();
  expect(nodeIncident(node("a", { state: "stopped" }), now)).toBeNull();
});
it("planted: 20 clicks use one board POST with the measured problem; all verified replies point to the same task", async () => {
  const db = openDb(":memory:");
  const problem = nodeIncident(node("archestra"), now)!;
  const posted: string[] = [];
  vi.stubGlobal("fetch", async (input: URL, init: RequestInit) => {
    if (init.body) posted.push(JSON.parse(String(init.body)).description);
    const incident = input.searchParams.get("incident") ?? new Headers(init.headers).get("Idempotency-Key");
    return Response.json({ id: "123", url: `${relay.origin}/tasks/123`, status: "working", incident });
  });
  const replies = await Promise.all(Array.from({ length: 20 }, () => requestRepair(db, relay, problem, problem, true)));
  expect(posted).toEqual(["Спрял процес."]);
  expect(replies.every((x) => x.receipt?.id === "123")).toBe(true);
  expect((await requestRepair(db, relay, problem, null, false)).receipt?.status).toBe("working");db.close();
});
it("never reports success from a lost reply or an untrusted link, and never blindly replays", async () => {
  const db = openDb(":memory:"); const p = nodeIncident(node("coolify"), now)!;
  const calls: string[] = [];
  vi.stubGlobal("fetch", async (url: URL, init: RequestInit) => {
    calls.push(init.method!); if (init.method === "POST") throw new Error("no response");
    return Response.json({ incident: url.searchParams.get("incident"), id: "7", url: "https://other.invalid/7", status: "done" });
  });
  for (let i = 0; i < 2; i++) expect(await requestRepair(db, relay, p, p, true)).toEqual({ state: "unconfirmed" });
  expect(calls).toEqual(["POST", "GET"]); db.close();
});

it("accepts automation only for an exact, operator-scoped reversible recipe above 70%", async () => {
  const { dispatch } = await import("../../ops/repair-relay.mts");
  const incident = { ...nodeIncident(node("ops", { kind: "script" }), now)!, incident: "x" };
  const rule = { node: "ops", reason: incident.description, owner: "DevOps", recipe: "refresh-observation", safe: true, reversible: true, confidence: 0.71 };
  expect(dispatch(incident, [rule])).toMatchObject({ mode: "run_and_report", reportRequired: true });
  for (const change of [{ confidence: 0.7 }, { confidence: 2 }, { reversible: false }, { safe: false }, { owner: "Jarvis" }, { reason: "other" }]) {
    expect(dispatch(incident, [{ ...rule, ...change }]).mode).toBe("approval_required");
  }
  expect(dispatch(incident, [{ ...rule, recipe: undefined } as unknown as typeof rule]).mode).toBe("approval_required");
  expect(dispatch({ ...incident, owner: "Jarvis" }, [{ ...rule, owner: "Jarvis" }]).mode).toBe("approval_required");
  expect(dispatch({ ...incident, approval: true }, [rule]).mode).toBe("approval_required");
});
