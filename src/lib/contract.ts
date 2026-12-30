import { z } from "zod";
import type { AgentWeeks } from "./agent-week";
import type { Audit } from "./scores";
import type { ProblemStatus } from "./repair";
import type { Supplies } from "./supplies";
import type { QmStatus } from "./qm";
import { PILLARS, isPillar } from "./pillars";

/**
 * The shapes that cross a boundary. "Source" schemas describe what the factory
 * sends to this server. "View" types are the only thing the browser receives.
 * Zod drops every field that is not listed, so nothing extra can leak through.
 */

export const Id = z.string().regex(/^[a-z0-9][a-z0-9._:/-]{0,119}$/i, "letters, digits and . _ : / - only");
const Time = z.iso.datetime({ offset: true });
const Text = (max: number) => z.string().trim().min(1).max(max);

export const NODE_KINDS = [
  "system", "agent", "bot", "model", "mcp", "client", "script", "service", "host", "store", "skill", "other",
] as const;
export const NodeKind = z.enum(NODE_KINDS);
export type NodeKind = z.output<typeof NodeKind>;

export const Factory = z.enum(["codeden", "marshal", "unassigned"]);
export type Factory = z.output<typeof Factory>;

const measured = z.number().nonnegative().optional();
const CodingDay = z.object({ requests: measured, sessions: measured, toolCalls: measured, failedRequests: measured,
  totalTokens: measured, billedCost: measured, subscriptionCost: measured });
const Names = z.array(Text(60)).max(60).optional();
const Count = z.number().int().nonnegative().max(100_000);
const ReadGap = z.enum(["denied", "unreachable", "unreadable"]);
const CodingAccess = z.object({
  at: Time, mcp: Names, skills: Names, allSkills: z.boolean().optional(),
  toolsCount: Count.optional(), skillsCount: Count.optional(), toolsGap: z.literal(true).optional(),
  skillsGap: ReadGap.optional(), mcpGap: ReadGap.or(z.literal("partial")).optional(),
});
const CodingLog = z.object({ calls: Count, failed: Count, unclear: Count });
const UsageGap = ReadGap.or(z.enum(["partial", "ambiguous", "unattributed"]));
export type UsageGap = z.output<typeof UsageGap>;
export type CodingLog = z.output<typeof CodingLog>;
export type CodingDay = z.output<typeof CodingDay>;
export type CodingAccess = z.output<typeof CodingAccess>;

const PowerGap = z.enum(["source", "link", "binding", "name", "ambiguous", "host", "state", "confirm_start", "confirm_stop"]);
export type PowerGap = z.output<typeof PowerGap>;

const SourceNodeShape = z.object({
  id: Id,
  parentId: Id.nullable().default(null),
  /** A kind this version does not know is shown as "other", never dropped. */
  kind: NodeKind.catch("other"),
  label: Text(60),
  state: z.enum(["ok", "blocked", "stopped"]),
  archived: z.literal(true).optional().catch(undefined),
  observedAt: Time,
  problemSince: Time.optional().catch(undefined),
  stoppedSince: Time.optional().catch(undefined),
  /** Last confirmed location is independent of whether power can be measured right now. */
  garageId: Id.optional(),
  power: z.enum(["running", "stopped", "unknown"]).optional(),
  powerGap: PowerGap.optional().catch(undefined),
  active: z.boolean().default(false),
  /** With `active`: at least one of those uses ended in an error. */
  failed: z.boolean().optional(),
  issues: z.number().int().min(0).max(9999).default(0),
  about: Text(400).optional(),
  blockedReason: Text(400).optional(),
  blockedBy: Id.optional(),
  independentFault: z.literal(true).optional(),
  role: Text(60).optional(),
  modelName: Text(96).optional(),
  catalogOnly: z.boolean().optional(),
  /** Coding clients have a home, not a second node for the gateway. The type is a grouping, not another service. */
  factory: Factory.optional(),
  codingType: Text(40).optional(),
  machine: Text(60).optional().catch(undefined),
  machineByFactory: z.literal(true).optional().catch(undefined),
  gatewayName: Text(60).optional().catch(undefined),
  gatewayAmbiguous: z.literal(true).optional().catch(undefined),
  profileToolsCount: Count.optional().catch(undefined),
  codingLog: CodingLog.optional().catch(undefined),
  codingLogGap: ReadGap.or(z.enum(["own", "unknown"])).optional().catch(undefined),
  codingDayGap: UsageGap.optional().catch(undefined),
  lastWorkAt: Time.optional().catch(undefined),
  codingDay: CodingDay.optional().catch(undefined),
  codingAccess: CodingAccess.optional().catch(undefined),
  busy: z.literal(true).optional(),
  answerCheck: z.object({ outcome: z.enum(["answered", "empty", "wrong", "transport", "unavailable", "pending"]), at: Time.optional() }).optional(),
  toolsCount: z.number().int().min(0).max(100_000).optional(),
  scope: Text(80).optional(),
  lastUsedAt: Time.optional(),
  /** Scripts only: how the last run ended, and when the next one is due. */
  exitCode: z.number().int().min(0).max(255).optional(),
  nextRunAt: Time.optional(),
  /** Plain numbers for the detail panel, e.g. machines / running / stopped. Never secrets. */
  stats: z.array(z.object({ label: Text(60), value: Text(60) })).max(12).optional(),
});
/** Known systems have a fixed name, so their rows may leave the label out. */
export const SourceNode = z.preprocess((raw) => {
  const id = (raw as { id?: unknown } | null)?.id;
  return typeof id === "string" && isPillar(id) ? { ...(raw as object), label: PILLARS[id].label } : raw;
}, SourceNodeShape);
export type SourceNode = z.output<typeof SourceNode>;

export const SourceLink = z.object({
  from: Id,
  to: Id,
  active: z.boolean().default(false),
  failed: z.boolean().optional(),
});
export type SourceLink = z.output<typeof SourceLink>;

/** Items are checked one by one later, so a single bad row cannot blank the whole map. */
export const SnapshotEnvelope = z.object({
  version: z.literal(1),
  generatedAt: Time,
  nodes: z.array(z.unknown()).max(3000),
  audit: z.unknown().optional(),
  supplies: z.unknown().optional(),
  history: z.unknown().optional(),
  backups: z.unknown().optional(),
  qm: z.unknown().optional(),
  storage: z.unknown().optional(),
  weekly: z.unknown().optional(),
  removed: z.array(Id).max(3000).optional(),
  links: z.array(z.unknown()).max(6000).default([]),
  // Both came later than the rest. A bad list here must not cost us the map, so it only counts as not sent.
  sights: z.array(z.unknown()).max(20).optional().catch(undefined),
  events: z.array(z.unknown()).max(300).optional().catch(undefined),
});

/** Parts of Archestra that need a permission of their own. */
export const SIGHTS = ["skills", "actions", "guardrails", "limits", "usage"] as const;
export type SightId = (typeof SIGHTS)[number];
export const Sight = z.object({
  id: z.enum(SIGHTS),
  /** own: it answers, but only with the reader's own rows, so silence proves nothing. pending: not read yet. */
  state: z.enum(["ok", "own", "denied", "unreachable", "unreadable", "pending"]),
  /** Only the scope of this log read. Successful transport is not proof of organization-wide access. */
  scope: z.enum(["admin", "own", "unknown"]).optional().catch("unknown"),
  /** The last time it was really read. */
  readAt: Time.optional(),
  facts: z.array(z.object({ label: Text(60), value: Text(60) })).max(6).optional(),
});
export type Sight = z.output<typeof Sight>;

/** One thing somebody did in Archestra. Never the arguments or the answer of a call. */
export const ActionEvent = z.object({
  id: Id,
  from: z.enum(["actions", "guardrails"]),
  at: Time,
  who: Text(80).optional(),
  nodeId: Id.optional(),
  what: Text(200),
  /** unclear: it was recorded, but not in words this version understands. It is never counted as fine. */
  result: z.enum(["blocked", "suspicious", "failed", "unclear", "allowed"]),
  why: Text(400).optional(),
});
/** The site derives status from the result; a collector-supplied UI status is never trusted. */
export type ActionEvent = z.output<typeof ActionEvent> & { status?: ProblemStatus };

export const CHANNELS = ["alerts", "reports", "scripts", "diagnostics", "learning"] as const;
export const ChannelId = z.enum(CHANNELS);
export type ChannelId = z.output<typeof ChannelId>;

export const FeedItem = z.object({
  id: Id,
  approvalNotice: z.literal(true).optional().catch(undefined),
  channel: ChannelId,
  level: z.enum(["info", "attention", "blocked"]).default("info"),
  title: Text(200),
  body: Text(4000).optional(),
  source: Text(60),
  nodeId: Id.optional(),
  causeId: Id.optional().catch(undefined),
  transition: z.enum(["problem", "recovered"]).optional().catch(undefined),
  occurredAt: Time,
});
export type FeedItem = z.output<typeof FeedItem>;

export const FeedEnvelope = z.object({
  version: z.literal(1),
  generatedAt: Time,
  items: z.array(z.unknown()).max(1000),
  work: z.unknown().optional(),
});

export type DataMode = "live" | "mock";

export interface SourceHealth {
  /** failing: no answer. invalid: it answered, but nothing in the answer can be used. */
  state: "ok" | "failing" | "invalid" | "not_configured";
  /** When the data on screen was made. Asking again does not change it, only a newer document does. */
  generatedAt: string | null;
  /** Rows of that document that could not be read. */
  rejected: number;
}

export interface NodeView extends Omit<SourceNode, "observedAt"> {
  /** Set by the site, never by a gateway or a collector row. */
  mapChoice?: true;
  mapHidden?: true;
  /** Derived by this site, not by the sender. A reachable service may have incomplete data. */
  advisory?: string;
  cause?: { root: string; via: string; until: number };
  /** He knows about this problem and asked for quiet until then. */
  snoozedUntil?: number;
  /** It was quiet and is back: the time came, or the reason is another one. */
  reminder?: "due" | "changed";
  /** null: nothing has ever reported this system. */
  observedAt: string | null;
}

export interface StatusView {
  mode: DataMode;
  serverNow: string;
  source: SourceHealth;
  /** undefined: not connected; null: unreadable. No guessed ratings. */
  audit?: Audit | null;
  /** undefined: the collector does not send it. null: unreadable. */
  supplies?: Supplies | null;
  /** undefined: the collector does not send QM yet. null: unreadable. Never healthy by default. */
  qm?: QmStatus | null;
  weekly?: AgentWeeks | null;
  /** Site-only map controls with no current telemetry node, including the garage pin. */
  mapExtras?: Pick<NodeView, "id" | "label" | "mapHidden">[];
  nodes: NodeView[];
  links: SourceLink[];
}

export interface ActivityView {
  mode: DataMode;
  serverNow: string;
  source: SourceHealth;
  /** null: the collector does not send this yet. */
  sights: Sight[] | null;
  events: ActionEvent[];
  /** Rows that could not be read. */
  rejected: number;
}

export interface MessageView extends FeedItem {
  /** How many times the same message came. The time shown is the newest. */
  times: number;
}

/** The newest message of the channels on the first screen. */
export interface LatestView {
  mode: DataMode;
  serverNow: string;
  source: SourceHealth;
  latest: Partial<Record<ChannelId, MessageView>>;
}

export interface ChannelView {
  mode: DataMode;
  serverNow: string;
  channel: ChannelId;
  source: SourceHealth;
  items: MessageView[];
  limited?: true;
}
