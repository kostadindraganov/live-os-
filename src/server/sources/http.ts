import "server-only";

const TIMEOUT_MS = 8000;
const MAX_BYTES = 4 * 1024 * 1024;

/**
 * Reads one JSON document with a read-only key. GET only. Redirects are refused
 * so the key can never follow one to another host.
 */
export async function fetchJson(url: string, key: string): Promise<unknown> {
  const response = await fetch(url, {
    headers: { Authorization: `Bearer ${key}`, Accept: "application/json" },
    redirect: "error",
    cache: "no-store",
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    throw new Error(`source answered ${response.status}`);
  }
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.byteLength;
    if (size > MAX_BYTES) throw new Error("source answer is too large");
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}
