import { ReadError } from "./http.mts";

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);
const DAY_MS = 24 * 60 * 60 * 1000;
const LINE = /(?:^|\n)approval:\s*(\{.*\})\s*$/;

/** Only these fields leave this machine. Live OS checks each of them again. */
const FIELDS = ["agent", "tool", "access", "reason", "task", "expiresAt", "actionHash"];

export const time = (v: unknown) => {
  if (typeof v !== "string" && typeof v !== "number") return undefined;
  const date = new Date(typeof v === "number" && v < 1e11 ? v * 1000 : v);
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
};
/** Notify's own time of an event. The message and the deadline of a request both come from here. `ts` is the real field. */
export const eventTime = (e: Json) =>
  time(e.ts ?? e.occurredAt ?? e.occurred_at ?? e.created_at ?? e.createdAt ?? e.timestamp ?? e.time);
export const eventId = (e: Json) => {
  const id = e.id ?? e.event_id ?? e.uuid;
  return typeof id === "number" ? String(id) : id;
};

/** The body of an event without the line that is meant for programs. */
export const withoutRequest = (body: string | undefined) => body?.replace(LINE, "").trim() || undefined;

/**
 * The approval requests among the Notify events of the last day: {type: "approval_request"} with an `approval`
 * object, or with a last body line `approval: {json}`. One without these details is passed on with its id only,
 * so Live OS counts it as unreadable instead of losing it. So is one without a time from Notify: the 24 hours must
 * never start from a time that the sender wrote. More than Live OS accepts is sent as it is, and it says it cannot read it.
 */
export function readRequests(events: unknown, now = Date.now()): Json[] {
  if (!Array.isArray(events)) throw new ReadError("unreadable", "Notify events have another shape");
  return events.filter(isObject).filter((e) => String(e.type).trim().toLowerCase() === "approval_request").flatMap((e) => {
    const requestedAt = eventTime(e);
    if (requestedAt && now - Date.parse(requestedAt) >= DAY_MS) return [];
    let details = e.approval;
    if (!isObject(details)) {
      try {
        details = JSON.parse(LINE.exec(String(e.body ?? ""))?.[1] ?? "null");
      } catch {
        details = null;
      }
    }
    const id = `notify-${String(eventId(e) ?? "")}`;
    if (!isObject(details) || !requestedAt) return [{ id }];
    const given = details;
    const fields = Object.fromEntries(FIELDS.filter((f) => f in given).map((f) => [f, given[f]]));
    // Meet the Live OS contract here, at the producer: plain text within its limits.
    // A long reason or a control character must not make the whole request unreadable.
    const plain = (v: unknown, max: number) => typeof v === "string"
      ? v.replace(/[^\P{C}\n]/gu, "").trim().slice(0, max) || undefined : v;
    fields.agent = plain(fields.agent, 60);
    fields.access = plain(fields.access, 20);
    fields.reason = plain(fields.reason, 600);
    if (isObject(fields.task)) fields.task = { ...fields.task, title: plain(fields.task.title, 200) };
    return [{ id, requestedAt, ...fields }];
  });
}
