import "server-only";
import { z } from "zod";
import { isAllowedSourceUrl } from "./source-url";

const optional = z
  .string()
  .trim()
  .optional()
  .transform((value) => value || undefined);

const sourceUrl = optional.refine((value) => !value || isAllowedSourceUrl(value), {
  message: "must be https, or http on a private address",
});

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
