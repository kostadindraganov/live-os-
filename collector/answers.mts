import { createHash, randomBytes } from "node:crypto";
import type { Target } from "./config.mts";
import { ReadError, request } from "./http.mts";
import type { Row } from "./readers.mts";

export interface Alias { node: string; route: string; cost: "free" | "metered" }
export interface Plan extends Target { aliases: Alias[]; paid: boolean }
type Outcome = "answered" | "empty" | "wrong" | "transport" | "unavailable";
export interface Answer { outcome: Outcome | "pending"; at?: string }
interface Result { id: string; binding: string; at: number; outcome: Outcome; failedSince?: number }
export interface AnswerMemory { last?: number; paid?: number; results: Result[] }
const HOUR = 3600_000;
const bad = (): never => { throw Error("Invalid answer probe configuration"); };
export function aliases(raw: unknown): Alias[] {
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > 64) return bad();
  const seen = new Set<string>();
  const routes = new Set<string>();
  return raw.map((a) => {
    if (!a || typeof a.node !== "string" || !/^(?:archestra\/agent|ninerouter\/(?:combo|model))\/[a-z0-9][a-z0-9_.:-]{0,79}$/i.test(a.node) ||
        seen.has(a.node) || typeof a.route !== "string" || !/^[a-z0-9][a-z0-9._:/-]{0,119}$/i.test(a.route) ||
        routes.has(a.route) || (a.node.startsWith("ninerouter/combo/") && a.route !== a.node.slice("ninerouter/combo/".length)) ||
        (a.cost !== "free" && a.cost !== "metered")) return bad();
    seen.add(a.node); routes.add(a.route);
    return { node: a.node, route: a.route, cost: a.cost };
  });
}

/** Only operator-bound, tool-free chat aliases. Never a real conversation, history or general agent key. */
async function answer(plan: Plan, alias: Alias): Promise<Outcome> {
  const marker = `OK${randomBytes(2).toString("hex")}`;
  try {
    const reply = await request(plan.url, {
      Authorization: `Bearer ${plan.key}`, "X-LiveOS-Probe": "1",
    }, { model: alias.route, messages: [{ role: "user", content: `Reply only: ${marker}` }],
      max_tokens: 8, stream: false, store: false, tool_choice: "none", temperature: 0 }, 16_384);
    const body = JSON.parse(reply.text);
    const choice = body?.choices?.[0];
    if (choice && choice.finish_reason !== undefined && choice.finish_reason !== "stop") return "unavailable";
    const message = choice?.message;
    if (body?.error || !Array.isArray(body?.choices) || message?.tool_calls?.length || message?.function_call) return "unavailable";
    // An agent check cannot be satisfied by the bare underlying model. Identify the executing route.
    if (alias.node.startsWith("archestra/agent/")) {
      if ((body.agent_id ?? reply.headers.get("x-liveos-agent-id")) !== alias.node.slice("archestra/agent/".length)) return "unavailable";
    } else if ((reply.headers.get("x-liveos-route") ?? body.model) !== alias.route) return "unavailable";
    if (!body.choices.length || (message?.role === "assistant" && (message.content === null || message.content?.trim?.() === ""))) return "empty";
    if (message?.role !== "assistant" || typeof message.content !== "string") return "unavailable";
    return message.content.trim() === marker ? "answered" : "wrong";
  } catch (e) {
    return e instanceof ReadError && e.trouble === "unreachable" && e.status !== 501 ? "transport" : "unavailable";
  }
}

const binding = (plan: Plan, a: Alias) => createHash("sha256").update(JSON.stringify([plan.url, a.node, a.route, a.cost])).digest("hex");
const negative = (v: Outcome) => v === "empty" || v === "wrong" || v === "transport";
const reasons = {
  empty: "Контролната заявка върна празен отговор.", wrong: "Отговорът не съдържа очаквания контролен текст.",
  transport: "Две поредни проби без връзка с маршрута. Не е потвърден отговор.",
};

/** Part of the existing collector cycle. Save the slot before sending, even across crashes. */
export class AnswerChecks {
  memory: AnswerMemory = { results: [] };
  private current = new Map<string, Result | undefined>();
  async tick(plan: Plan, observed: Row[], now: number, reserve: () => boolean) {
    const usable = new Set(observed.filter((r) => r.state === "ok" && (r.kind === "agent" || r.kind === "model")).map((r) => r.id));
    const scoped = plan.aliases.filter((a) => a.cost === "free" || plan.paid);
    // Do not forget a recent attempt merely because inventory was temporarily inaccessible.
    const stopped = new Set(observed.filter((r) => r.state === "stopped").map((r) => r.id));
    const previous = this.memory.results.filter((r) => plan.aliases.some((a) => r.id === a.node && binding(plan, a) === r.binding))
      .map((r) => stopped.has(r.id) ? { ...r, outcome: "unavailable" as const, failedSince: undefined } : r);
    this.memory.results = previous;
    this.current = new Map(plan.aliases.map((a) => [a.node, scoped.includes(a) ? previous.find((r) => r.id === a.node) : undefined]));
    if (this.memory.last !== undefined && now - this.memory.last < HOUR / 4) return;
    const due = scoped.filter((a) => {
      if (!usable.has(a.node)) return false;
      if (a.cost === "metered" && this.memory.paid !== undefined && now - this.memory.paid < 6 * HOUR) return false;
      const r = this.current.get(a.node);
      return !r || now - r.at >= (r.outcome === "transport" && r.failedSince === undefined ? HOUR : 24 * HOUR);
    }).sort((a,b) => Number(a.cost === "metered") - Number(b.cost === "metered") ||
      (this.current.get(a.node)?.at ?? 0) - (this.current.get(b.node)?.at ?? 0));
    const next = due[0];
    if (!next) return;
    this.memory.last = now;
    if (next.cost === "metered") this.memory.paid = now;
    // Persist a per-target slot as well: a crash during the POST must not buy another attempt.
    const held: Result = { id: next.node, binding: binding(plan, next), at: now, outcome: "unavailable" };
    this.memory.results = [...previous.filter((v) => v.id !== next.node), held];
    if (!reserve()) { this.memory.results = previous; return; }
    const before = this.current.get(next.node);
    const outcome = await answer(plan, next);
    const failed = negative(outcome) && (outcome !== "transport" || (before?.outcome === "transport" && now - before.at <= 36 * HOUR));
    const result = { ...held, outcome,
      failedSince: failed ? before?.failedSince ?? now : undefined };
    this.memory.results = [...previous.filter((v) => v.id !== next.node), result];
    this.current.set(next.node, result);
  }

  project<T extends Row>(row: T, now: number): T {
    if (row.state !== "ok" || !this.current.has(row.id)) return row;
    const r = this.current.get(row.id);
    if (!r || r.at > now || now - r.at > 36 * HOUR) {
      return { ...row, active: false, unproven: true, answerCheck: { outcome: "pending" } };
    }
    const answerCheck = { at: new Date(r.at).toISOString(), outcome: r.outcome };
    if (r.outcome === "answered") return { ...row, catalogOnly: false, answerCheck };
    if (r.failedSince === undefined || r.outcome === "unavailable") return { ...row, active: false, unproven: true, answerCheck };
    return { ...row, active: false, state: "blocked", independentFault: true, problemSince: new Date(r.failedSince).toISOString(),
      blockedReason: reasons[r.outcome], answerCheck };
  }
}
