import "server-only";
import { z } from "zod";
import { forbiddenIn } from "@/lib/approvals";
import { readSigningKey } from "./signer";
import { isAllowedSourceUrl } from "./source-url";

const optional = z
  .string()
  .trim()
  .optional()
  .transform((value) => value || undefined);

const sourceUrl = optional.refine((value) => !value || isAllowedSourceUrl(value), {
  message: "must be https, or http on a private address",
});

function isSigningKey(value: string): boolean {
  try {
    readSigningKey(value);
    return true;
  } catch {
    return false;
  }
}

const schema = z
  .object({
    LIVEOS_ORIGIN: z.url().transform((value) => new URL(value).origin),
    LIVEOS_PASSWORD: z.string().min(16, "must be at least 16 characters").max(512),
    LIVEOS_DB_PATH: z.string().min(1).default("./data/live-os.db"),
    LIVEOS_TRUSTED_PROXY_HOPS: z.coerce.number().int().min(0).max(5).default(1),
    LIVEOS_DATA_MODE: z.enum(["live", "mock"]).default("live"),
    ARCHESTRA_STATUS_URL: sourceUrl,
    ARCHESTRA_READ_KEY: optional,
    NOTIFY_FEED_URL: sourceUrl,
    NOTIFY_READ_KEY: optional,
    APPROVALS_URL: sourceUrl,
    APPROVALS_READ_KEY: optional,
    LIVEOS_SIGNING_KEY: optional.refine((value) => !value || isSigningKey(value), { message: "must come from scripts/signing-key.mjs" }),
    LIVEOS_APPROVABLE_TOOLS: optional.transform((value, context) => {
      const list = (value ?? "").split(",").map((item) => item.trim()).filter(Boolean);
      for (const item of list) {
        if (!/^[a-z0-9][a-z0-9._:/-]{0,119}=(?:read|write)$/i.test(item)) context.addIssue({ code: "custom", message: "must be a list like tool_name=read,other_tool=write" });
        else if (forbiddenIn(item.split("=")[0]!)) context.addIssue({ code: "custom", message: "names a tool for admin rights, secrets, money or deletion" });
      }
      return new Set(list) as ReadonlySet<string>;
    }),
    LIVEOS_KEY_DROP_TOKEN_HASH: optional.refine((value) => !value || /^[0-9a-f]{64}$/.test(value), { message: "must be a sha256 hex hash" }),
    LIVEOS_DECISIONS_KEY: optional.refine((value) => !value || value.length >= 32, { message: "must be at least 32 characters" }),
  })
  .superRefine((v, context) => {
    const names = ["APPROVALS_URL", "APPROVALS_READ_KEY", "LIVEOS_SIGNING_KEY", "LIVEOS_DECISIONS_KEY"] as const;
    if (names.every((name) => !v[name])) return;
    for (const name of names) {
      if (!v[name]) context.addIssue({ code: "custom", path: [name], message: "is required: approvals need all four settings" });
    }
    if (v.LIVEOS_DECISIONS_KEY && [v.APPROVALS_READ_KEY, v.ARCHESTRA_READ_KEY, v.NOTIFY_READ_KEY, v.LIVEOS_PASSWORD].includes(v.LIVEOS_DECISIONS_KEY)) {
      context.addIssue({ code: "custom", path: ["LIVEOS_DECISIONS_KEY"], message: "must not be used for anything else" });
    }
  })
  .refine((v) => !v.ARCHESTRA_STATUS_URL || v.ARCHESTRA_READ_KEY, {
    path: ["ARCHESTRA_READ_KEY"],
    message: "is required when ARCHESTRA_STATUS_URL is set",
  })
  .refine((v) => !v.NOTIFY_FEED_URL || v.NOTIFY_READ_KEY, {
    path: ["NOTIFY_READ_KEY"],
    message: "is required when NOTIFY_FEED_URL is set",
  });

export type Env = z.output<typeof schema>;

let cached: Env | undefined;

export function parseEnv(source: Record<string, string | undefined>): Env {
  const result = schema.safeParse(source);
  if (!result.success) {
    // Names and reasons only. Never print a value.
    const problems = result.error.issues.map((i) => `${i.path.join(".")} ${i.message}`);
    throw new Error(`Live OS settings are not valid: ${problems.join("; ")}`);
  }
  return result.data;
}

export function env(): Env {
  cached ??= parseEnv(process.env);
  return cached;
}
