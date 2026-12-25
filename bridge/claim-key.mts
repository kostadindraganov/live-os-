// One-time, run as root on ops-scripts after the key is dropped in Live OS.
// Claims the live-os-bridge Archestra key over HTTPS with the decisions key,
// writes /etc/live-os-bridge/archestra-key mode 600, verifies Archestra
// answers with it. Prints statuses only, never the key.
import { chmodSync, readFileSync, renameSync, writeFileSync } from "node:fs";

const liveos = (process.env.LIVEOS_URL ?? "https://live.kokimoto.net").replace(/\/$/, "");
const archestra = (process.env.ARCHESTRA_URL ?? "https://archestra.kokimoto.net").replace(/\/$/, "");
const decisionsFile = process.env.LIVEOS_DECISIONS_KEY_FILE ?? "/etc/live-os-bridge/decisions-key";
const target = process.env.ARCHESTRA_KEY_FILE ?? "/etc/live-os-bridge/archestra-key";

const decisionsKey = readFileSync(decisionsFile, "utf8").trim();
const claim = await fetch(`${liveos}/api/key-drop/claim`, {
  headers: { Authorization: `Bearer ${decisionsKey}`, Accept: "application/json" },
  redirect: "manual",
  signal: AbortSignal.timeout(15_000),
});
if (claim.status === 404) {
  console.log("[claim-key] nothing waiting yet");
  process.exit(2);
}
if (!claim.ok) throw new Error(`claim answered ${claim.status}`);
const doc = (await claim.json()) as { key?: unknown };
if (typeof doc.key !== "string" || !/^\S{16,512}$/.test(doc.key)) throw new Error("claim shape");

const check = await fetch(`${archestra}/api/agents?limit=1`, {
  headers: { Authorization: doc.key, Accept: "application/json" },
  redirect: "manual",
  signal: AbortSignal.timeout(15_000),
});
if (!check.ok) throw new Error(`archestra answered ${check.status} with the claimed key; not written`);

writeFileSync(`${target}.tmp`, `${doc.key}\n`, { mode: 0o600 });
chmodSync(`${target}.tmp`, 0o600);
renameSync(`${target}.tmp`, target);
console.log("[claim-key] key written, archestra answers, receiver record deleted");
