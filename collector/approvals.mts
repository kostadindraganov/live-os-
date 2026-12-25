import { ReadError } from "./http.mts";

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);
const DAY_MS = 24 * 60 * 60 * 1000;
const LINE = /(?:^|\n)approval:\s*(\{.*\})\s*$/;

/** Only these fields leave this machine. Live OS checks each of them again. */
const FIELDS = ["agent", "tool", "access", "reason", "task", "requestedAt", "expiresAt", "actionHash"];

/** The body of an event without the line that is meant for programs. */
export const withoutRequest = (body: string | undefined) => body?.replace(LINE, "").trim() || undefined;

/**
 * The approval requests among the Notify events of the last day: {type: "approval_request"} with an `approval`
 * object, or with a last body line `approval: {json}`. One without these details is passed on with its id only,
 * so Live OS counts it as unreadable instead of losing it.
 */
export function readRequests(events: unknown, now = Date.now()): Json[] {
  if (!Array.isArray(events)) throw new ReadError("unreadable", "Notify events have another shape");
  return events.filter(isObject).filter((e) => e.type === "approval_request").flatMap((e) => {
    const at = typeof e.ts === "number" ? e.ts * (e.ts < 1e11 ? 1000 : 1) : Date.parse(String(e.ts ?? ""));
    if (Number.isFinite(at) && now - at > DAY_MS) return [];
    let details = e.approval;
    if (!isObject(details)) {
      try {
        details = JSON.parse(LINE.exec(String(e.body ?? ""))?.[1] ?? "null");
      } catch {
        details = null;
      }
    }
    const id = `notify-${String(e.id ?? "")}`;
    const requestedAt = Number.isFinite(at) ? new Date(at).toISOString() : undefined;
    if (!isObject(details)) return [{ id }];
    const given = { ...details, ...(requestedAt ? { requestedAt } : {}) }; // Notify's own time wins over the sender's
    return [{ id, ...Object.fromEntries(FIELDS.filter((f) => f in given).map((f) => [f, (given as Json)[f]])) }];
  }).slice(0, 200);
}
