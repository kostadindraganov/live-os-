// Stands in for the read-only endpoint. Tests switch its behaviour through /set.
import { createServer } from "node:http";

const port = Number(process.argv[2] ?? 3190);
let mode = process.argv[3] ?? "ok";
createServer((req, res) => {
  const url = new URL(req.url, "http://x");
  const send = (status, body) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
  if (url.pathname === "/ready") return send(200, {});
  if (url.pathname === "/set") { mode = url.searchParams.get("mode"); return send(200, { mode }); }
  if (req.headers.authorization !== "Bearer e2e-read-key") return send(401, {});
  if (mode === "down") return send(500, { secret: "LEAK-CANARY" });
  const now = new Date().toISOString();
  const envelope = { version: 1, generatedAt: now };
  if (url.pathname === "/feed") {
    return send(200, { ...envelope, items: [{ id: "x1", channel: "alerts", level: "blocked", title: "Истинска аларма от източника", source: "Notify", occurredAt: now, nodeId: "brain" }] });
  }
  const node = (id, extra = {}) => ({ id, label: id, kind: "system", state: "ok", observedAt: now, internalToken: "LEAK-CANARY", ...extra });
  if (mode === "long") {
    const names = ["Централизирано наблюдение на системите и агентите", "Свръхдългоименуванасистемабезинтервализапроверканакартата"];
    return send(200, { ...envelope, nodes: [node("archestra"), ...names.map((label, i) => node(`extra-${i}`, { label }))], links: [] });
  }
  return send(200, { ...envelope, nodes: [node("archestra"), node("brain"), node("mcp-fresh", { parentId: "archestra", kind: "mcp", label: "Нов MCP" })], links: [] });
}).listen(port);
