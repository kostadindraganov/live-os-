import { createHash, timingSafeEqual } from "node:crypto";
import { type Server, createServer } from "node:http";
import { type Collector, POLL_MS } from "./collector.mts";

const digest = (value: string) => createHash("sha256").update(value).digest();

/** GET only. Three documents behind one read-only key, and a health check that says nothing else. */
export function serve(collector: Collector, readKey: string): Server {
  const expected = digest(`Bearer ${readKey}`);
  return createServer({ requestTimeout: 10_000, maxHeaderSize: 8192 }, (req, res) => {
    const send = (status: number, body: string) =>
      res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" }).end(body);
    if (req.method !== "GET") return send(405, '{"error":"read_only"}');
    if (req.url === "/health") {
      const alive = Date.now() - collector.madeAt < 3 * POLL_MS;
      return send(alive ? 200 : 503, JSON.stringify({ ok: alive }));
    }
    if (!timingSafeEqual(digest(req.headers.authorization ?? ""), expected)) return send(401, '{"error":"unauthorized"}');
    if (req.url === "/approvals") {
      const { approvals } = collector;
      return approvals ? send(200, approvals) : send(503, '{"error":"starting"}');
    }
    const { documents } = collector;
    if (req.url !== "/status" && req.url !== "/feed") return send(404, '{"error":"not_found"}');
    if (!documents) return send(503, '{"error":"starting"}');
    return send(200, req.url === "/status" ? documents.status : documents.feed);
  });
}
