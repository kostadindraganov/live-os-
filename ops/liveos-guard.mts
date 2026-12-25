/** Board 203. Imported by the guard's existing pass, or run once. No scheduler, retries, delivery or failover. */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { isAllowedSourceUrl } from "../src/server/source-url.ts";

export interface GuardSettings { origin: string; collector: string; key: string }
export interface Checks { liveOS: boolean; collector: boolean; freshInDashboard: boolean | null }
async function read(url: string, key?: string): Promise<{ ok?: boolean; observedAt?: number } | null> {
  try {
    const result = await fetch(url, { cache: "no-store", redirect: "error", signal: AbortSignal.timeout(11_000),
      headers: key ? { Authorization: `Bearer ${key}` } : {} });
    if (result.status !== 200 || !result.body || !result.headers.get("content-type")?.includes("application/json")) {
      await result.body?.cancel(); return null;
    }
    const chunks: Uint8Array[] = [];
    let size=0;
    for await (const chunk of result.body) {
      if ((size+=chunk.byteLength) > 1024) return null;
      chunks.push(chunk);
    }
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch { return null; }
}

export async function checkLiveOS({ origin, collector, key }: GuardSettings): Promise<Checks> {
  for (const base of [origin, collector]) {
    if (!isAllowedSourceUrl(base) || new URL(base).origin !== base) throw Error("Invalid guard origin");
  }
  if (origin === collector || !origin.startsWith("https://") || !key || key.length < 32 || /\s/.test(key)) throw Error("Invalid guard settings");
  const [app, direct, snapshot] = await Promise.all([
    read(`${origin}/api/health`), read(`${collector}/health`), read(`${origin}/api/guard`,key),
  ]);
  // An upstream cache replaying a past success must not keep the observer green.
  const age = Date.now() - Number(snapshot?.observedAt);
  const liveOS = app?.ok === true;
  return { liveOS, collector: direct?.ok === true,
    freshInDashboard: !liveOS ? null : snapshot?.ok === true && typeof snapshot.observedAt === "number" && age >= -2000 && age <= 180_000 };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const result=await checkLiveOS({ origin: process.env.LIVEOS_ORIGIN ?? "", collector: process.env.COLLECTOR_ORIGIN ?? "",
      key: readFileSync(process.env.LIVEOS_GUARD_KEY_FILE ?? "", "utf8").trim() });
    console.log(JSON.stringify(result));
    if (!result.liveOS || !result.collector || !result.freshInDashboard) process.exitCode=1;
  } catch {
    console.error("Live OS guard: configuration unavailable");process.exitCode=2;
  }
}
