import { z } from "zod";

/**
 * The shapes that cross a boundary. "Source" schemas describe what the factory
 * sends to this server. "View" types are the only thing the browser receives.
 * Zod drops every field that is not listed, so nothing extra can leak through.
 */

const Id = z.string().regex(/^[a-z0-9][a-z0-9._:/-]{0,119}$/i, "letters, digits and . _ : / - only");
const Time = z.iso.datetime({ offset: true });
const Text = (max: number) => z.string().trim().min(1).max(max);

export const NODE_KINDS = [
  "system", "agent", "bot", "model", "mcp", "client", "script", "service", "host", "store", "other",
] as const;
export const NodeKind = z.enum(NODE_KINDS);
export type NodeKind = z.output<typeof NodeKind>;

export const SourceNode = z.object({
  id: Id,
  parentId: Id.nullable().default(null),
  /** A kind this version does not know is shown as "other", never dropped. */
  kind: NodeKind.catch("other"),
  label: Text(60),
  state: z.enum(["ok", "blocked"]),
  observedAt: Time,
  active: z.boolean().default(false),
  issues: z.number().int().min(0).max(9999).default(0),
  about: Text(400).optional(),
  blockedReason: Text(400).optional(),
  toolsCount: z.number().int().min(0).max(100_000).optional(),
  scope: Text(80).optional(),
  lastUsedAt: Time.optional(),
});
export type SourceNode = z.output<typeof SourceNode>;

export const SourceLink = z.object({
  from: Id,
  to: Id,
  active: z.boolean().default(false),
});
export type SourceLink = z.output<typeof SourceLink>;

/** Items are checked one by one later, so a single bad row cannot blank the whole map. */
export const SnapshotEnvelope = z.object({
  version: z.literal(1),
  generatedAt: Time,
  nodes: z.array(z.unknown()).max(3000),
  links: z.array(z.unknown()).max(6000).default([]),
});

export const CHANNELS = ["alerts", "reports", "learning"] as const;
export const ChannelId = z.enum(CHANNELS);
export type ChannelId = z.output<typeof ChannelId>;

export const FeedItem = z.object({
  id: Id,
  channel: ChannelId,
  level: z.enum(["info", "attention", "blocked"]).default("info"),
  title: Text(200),
  body: Text(4000).optional(),
  source: Text(60),
  nodeId: Id.optional(),
  occurredAt: Time,
});
export type FeedItem = z.output<typeof FeedItem>;

export const FeedEnvelope = z.object({
  version: z.literal(1),
  generatedAt: Time,
  items: z.array(z.unknown()).max(1000),
});

export type DataMode = "live" | "mock";

export interface SourceHealth {
  state: "ok" | "failing" | "not_configured";
  /** When this server last got a valid answer. */
  lastSuccessAt: string | null;
  /** Rows refused because they did not match the contract. */
  rejected: number;
}

export interface NodeView extends Omit<SourceNode, "observedAt"> {
  /** null: nothing has ever reported this system. */
  observedAt: string | null;
}

export interface StatusView {
  mode: DataMode;
  serverNow: string;
  source: SourceHealth;
  nodes: NodeView[];
  links: SourceLink[];
}

export interface ChannelView {
  mode: DataMode;
  serverNow: string;
  channel: ChannelId;
  source: SourceHealth;
  items: FeedItem[];
}
