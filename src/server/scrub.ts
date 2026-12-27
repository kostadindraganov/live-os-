import { createHash } from "node:crypto";

/**
 * Last line of defence. Sources must not send secrets, but if one slips into a
 * title or an error text, the browser gets a placeholder instead.
 */
const PATTERNS: RegExp[] = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g,
  /\bBearer\s+[A-Za-z0-9._~+/=-]{12,}/gi,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]*/g,
  // Broad on purpose: it also hides plain names such as "archestra-agent-summarizer". Better than missing a key.
  /\b(?:sk|pk|rk|gh[pousr]|github_pat|glpat|xox[abprs]|hf|re|archestra)[-_][A-Za-z0-9_-]{16,}/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\bAIza[0-9A-Za-z_-]{30,}/g,
  /(\b[a-z][a-z0-9+.-]*:\/\/)[^\s/:@]+:[^\s/@]+@/gi,
  /\b((?:api[_-]?key|token|secret|password|passwd|парола)\s*[=:]\s*)["']?[^\s"',;]{6,}["']?/gi,
];

const HIDDEN = "[скрито]";

export function scrub(text: string): string {
  return PATTERNS.reduce(
    (value, pattern) =>
      value.replace(pattern, (_match, prefix: unknown) => (typeof prefix === "string" ? prefix + HIDDEN : HIDDEN)),
    text,
  );
}

/**
 * An id must stay unique, so one that looks like a secret becomes a fingerprint, not a placeholder.
 * The same id gives the same fingerprint everywhere: nodes, parents, links and messages.
 */
export function publicId(id: string): string {
  return scrub(id) === id ? id : `hidden-${createHash("sha256").update(id).digest("hex").slice(0, 24)}`;
}

const ID_FIELDS = new Set(["id", "parentId", "garageId", "blockedBy", "causeId", "nodeId", "from", "to"]);

export function scrubDeep<T extends object>(value: T): T {
  return Object.fromEntries(
    Object.entries(value).map(([key, v]) => {
      if (typeof v !== "string") return [key, v];
      return [key, ID_FIELDS.has(key) ? publicId(v) : scrub(v)];
    }),
  ) as T;
}
