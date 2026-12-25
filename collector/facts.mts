import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { connect } from "node:tls";

/**
 * Facts that no system tells by itself: what runs out, what was backed up. The checks on this machine write them as small
 * JSON files into one folder. This program only reads them, so it needs no key of Firecrawl, Voyage or a bank.
 */
export type FileState = "ok" | "missing" | "unreadable";
const MAX_BYTES = 256 * 1024;

export async function readFacts(folder: string | null, name: string): Promise<{ state: FileState; rows: unknown[] }> {
  if (!folder) return { state: "missing", rows: [] };
  try {
    const path = join(folder, `${name}.json`);
    if ((await stat(path)).size > MAX_BYTES) return { state: "unreadable", rows: [] };
    const doc = JSON.parse(await readFile(path, "utf8")) as { version?: unknown; rows?: unknown } | null;
    // The rows are checked one by one on the site. One bad row must not hide the others.
    return doc?.version === 1 && Array.isArray(doc.rows) ? { state: "ok", rows: doc.rows.slice(0, 200) } : { state: "unreadable", rows: [] };
  } catch (error) {
    return { state: (error as NodeJS.ErrnoException).code === "ENOENT" ? "missing" : "unreadable", rows: [] };
  }
}

/** Until when the certificate that a visitor gets is valid. The handshake is all: nothing is asked of the site. */
export function certificateEnd(host: string, port = 443): Promise<string> {
  return new Promise((resolve, reject) => {
    // An expired or unknown certificate must be read too, that is the very case to report. Nothing is sent over it.
    const socket = connect({ host, port, servername: host, rejectUnauthorized: false, timeout: 10_000 }, () => {
      const end = Date.parse(socket.getPeerCertificate().valid_to ?? "");
      socket.destroy();
      if (Number.isFinite(end)) resolve(new Date(end).toISOString());
      else reject(new Error("no certificate"));
    });
    socket.once("timeout", () => socket.destroy(new Error("no answer in time")));
    socket.once("error", reject);
  });
}

const EVERY_MS = 6 * 60 * 60 * 1000;
const RETRY_MS = 10 * 60 * 1000;

/** Certificates change once in months, so they are looked at four times a day. A failed look keeps the last one with its real date. */
export class Certificates {
  private readonly seen = new Map<string, { expiresAt: string; checkedAt: string }>();
  private next = 0;
  private readonly hosts: string[];
  private readonly look: typeof certificateEnd;

  constructor(hosts: string[], look = certificateEnd) {
    this.hosts = hosts;
    this.look = look;
  }

  async read(now: number): Promise<object[]> {
    if (now >= this.next && this.hosts.length) {
      const results = await Promise.allSettled(this.hosts.map(async (host) => {
        this.seen.set(host, { expiresAt: await this.look(host), checkedAt: new Date(now).toISOString() });
      }));
      this.next = now + (results.some((r) => r.status === "rejected") ? RETRY_MS : EVERY_MS);
    }
    return this.hosts.map((host) => {
      const last = this.seen.get(host);
      return { id: `certificate/${host}`, kind: "certificate", label: host, renews: true, source: "Връзка към сайта", ...(last ?? { unread: "Сайтът не отговори на проверката." }) };
    });
  }
}
