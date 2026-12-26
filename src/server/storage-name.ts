import { scrub } from "./scrub.ts";

/** Shared by the collector and the API. Reject a suspect label outright, never show a prefix. */
export function storageName(value: unknown): string | undefined {
  if (typeof value !== "string") return;
  const name = value.trim();
  if (!name || name.length > 96 || name === "." || name === ".." || scrub(name) !== name) return;
  if (!/^[\p{L}\p{N}\p{M} ._()\[\]#+,'’–—-]+$/u.test(name) || /[A-Za-z0-9]{28,}|\bBearer\b/i.test(name)) return;
  return name;
}
