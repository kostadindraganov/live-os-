// Stands in for the read-only endpoint. Tests switch its behaviour through /set.
import { createServer } from "node:http";

const port = Number(process.argv[2] ?? 3190);
let mode = process.argv[3] ?? "ok";
/** Documents given word for word through POST /documents. */
let documents = {};
const cases = new Map();
let posts = 0;
createServer(async (req, res) => {
  const url = new URL(req.url, "http://x");
  const send = (status, body) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
  if (url.pathname === "/repairs" && process.env.E2E_REPAIR) {
    if (req.headers.authorization !== `Bearer ${process.env.E2E_REPAIR}`) return send(401, {});
    if (req.method === "POST") {
      let body = ""; for await (const chunk of req) body += chunk;
      const data = JSON.parse(body); posts++;
      if (data.description !== "Няма връзка с ядрото." || data.owner !== "Jarvis") return send(422, {});
      const task = { incident: data.incident, status: "created", id: "8123", url: "https://board.invalid/tasks/8123" };
      cases.set(data.incident, task); return send(200, task);
    }
    const found = cases.get(url.searchParams.get("incident"));
    return found ? send(200, found) : send(404, {});
  }
  if (url.pathname === "/post-count" && process.env.E2E_REPAIR) return send(200, { posts });
  if (url.pathname === "/ready") return send(200, {});
  if (url.pathname === "/set") { mode = url.searchParams.get("mode"); return send(200, { mode }); }
  if (url.pathname === "/documents") {
    let body = "";
    for await (const chunk of req) body += chunk;
    documents = { ...documents, ...JSON.parse(body) };
    return send(200, {});
  }
  if (process.env.E2E_WORK_READ ? req.headers.authorization !== `Bearer ${process.env.E2E_WORK_READ}` : req.headers.authorization !== "Bearer e2e-read-key") return send(401, {});
  if (mode === "down") return send(500, { secret: "LEAK-CANARY" });
  if (url.pathname === "/approvals" && !documents["/approvals"]) return send(200, { version: 1, generatedAt: new Date().toISOString(), requests: [] });
  if (documents[url.pathname]) return send(200, documents[url.pathname]);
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
