import { z } from "zod";

/** What crosses the border from the factory and from the browser. Apart from approvals.ts, so the browser does not load the checker. */
const Time = z.iso.datetime({ offset: true });
/** Invisible and direction-changing characters could make the text read as something else. */
const Plain = (max: number) => z.string().trim().min(1).max(max).regex(/^(?:[^\p{C}\p{Zl}\p{Zp}]|\n)*$/u, "plain text only");
/** No slash: it travels inside an address. */
export const RequestId = z.string().regex(/^[a-z0-9][a-z0-9._:-]{7,119}$/i);

/** What the factory sends when an agent lacks a tool. Always for one task: there is no wider kind. */
export const ApprovalRequest = z.object({
  id: RequestId,
  agent: Plain(60),
  tool: z.string().regex(/^[a-z0-9][a-z0-9._:/-]{0,119}$/i),
  access: Plain(20),
  reason: Plain(600),
  task: z.object({ id: z.string().regex(/^[a-z0-9#][a-z0-9._:/#-]{0,119}$/i), title: Plain(200) }),
  requestedAt: Time,
  /** May only shorten the 24 hours. */
  expiresAt: Time.optional(),
  /** SHA-256 of the exact call, when the sender knows it. It is signed too. */
  actionHash: z.string().regex(/^[0-9a-f]{64}$/).optional(),
});
export type ApprovalRequest = z.output<typeof ApprovalRequest>;

export const ApprovalsEnvelope = z.object({
  version: z.literal(1),
  generatedAt: Time,
  requests: z.array(z.unknown()).max(200),
});

export const DecisionBody = z.object({
  decision: z.enum(["approve", "deny"]),
  /** Fingerprint of the request as it was on the screen. */
  digest: z.string().regex(/^[0-9a-f]{64}$/),
});
