/** Where to go after login. Only a path on this site, never another address. */
export function safeNextPath(value: unknown): string {
  if (typeof value !== "string" || !value.startsWith("/")) return "/";
  try {
    const base = "http://liveos.invalid";
    const url = new URL(value, base);
    return url.origin === base && !url.pathname.startsWith("//") && !url.pathname.startsWith("/api/") ? url.pathname + url.search : "/";
  } catch {
    return "/";
  }
}
