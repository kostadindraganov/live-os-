import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { Collector } from "../../collector/collector.mts";
import { readConfig } from "../../collector/config.mts";

/** Real reader → join → skills and usage → snapshot. Only the upstream HTTP responses are simulated. */
export async function sfSnapshot(disconnected = false) {
  const id = (i: number) => `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`;
  const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
  const gateways = ["sf-claude", "sf-codex", "sf-cursor", "sf-opencode", "sf-agy", "marshal-code", "pi", "qm"].map((slug, i) => ({
    id: id(i + 1), name: slug === "qm" ? "QM" : slug, slug, agentType: "mcp_gateway", scope: "org", toolsCount: i ? 60 : 31,
    lastUsedAt: ago(2), labels: slug === "marshal-code" ? [{ key: "factory", value: "marshal" }, { key: "codingType", value: "Codex" }]
      : slug === "pi" ? [{ key: "machine", value: "VM-2" }, { key: "codingType", value: "Pi CLI" }] : [],
  }));
  if (disconnected) gateways.splice(5, 2); // no marshal MCP gateway or standalone coder
  const profile = { id: id(21), name: "Codex A", agentType: "agent", gatewayId: id(2), toolsCount: 4, status: "idle" };
  const server = createServer((req, res) => {
    const { pathname, searchParams } = new URL(req.url!, "http://localhost");
    const send = (data: unknown, status = 200) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(data));
    if (req.method !== "GET") return send({}, 403);
    if (pathname === "/api/agents") {
      const ids = searchParams.get("ids")?.split(",");
      const data = ids ? gateways.filter((g) => ids.includes(g.id)).map((g) => ({ ...g,
        tools: Array.from({ length: g.toolsCount }, (_, i) => ({ catalogId: id(91 + i % 2), name: "LEAK-CANARY" })) }))
        : [...gateways.map((g) => disconnected && g.slug === "sf-claude" ? { ...g, toolsCount: 0 } : g), profile];
      return send({ data, pagination: { hasNext: false } });
    }
    if (pathname.startsWith("/api/agents/") && pathname.endsWith("/skills")) return send({
      skills: [{ id: id(71), name: "Преглед на код", description: "LEAK-CANARY" }, { id: id(72), name: "Тестове" }],
      skillIds: [id(71), id(72)], accessAllSkills: false, mcpSkills: [],
    });
    if (pathname === "/api/internal_mcp_catalog") return send([{ id: id(91), name: "GitHub" }, { id: id(92), name: "Kaneo" }]);
    if (pathname === "/api/mcp_server") return send([91, 92].map((i) => ({ catalogId: id(i), localInstallationStatus: "success" })));
    if (pathname === "/api/user/permissions") return send({ log: ["read", "admin"] });
    if (pathname === "/api/mcp-tool-calls") return send({ data: [
      { id: id(81), agentId: id(1), mcpServerName: "GitHub", method: "tools/list", createdAt: ago(2) },
      ...[8, 12].map((mins) => ({ id: id(100 + mins), agentId: id(1), mcpServerName: "GitHub", method: "tools/call",
        createdAt: ago(mins), toolResult: { isError: mins === 12 } })),
    ] });
    if (pathname === "/api/statistics/overview") return send({ totalRequests: 12, totalTokens: 9310, totalCost: 99 });
    if (pathname === "/api/statistics/agent-usage") return send({ totals: { requests: 12 }, data: [
      { kind: "client", agentId: null, agentName: "Claude Code", totalTokens: 9000, billedCost: 98 },
      { kind: "agent", agentId: id(21), requests: 3, toolCalls: 6, sessions: 1, failedRequests: 1, totalTokens: 310, billedCost: 1, subscriptionCost: 0.23 },
    ] });
    if (pathname === "/api2/json/cluster/resources") return send({ data: [{ type: "node", node: "lab", status: "online" },
      ...(disconnected ? [{ type: "lxc", node: "lab", name: "factory", vmid: 118, status: "stopped" }] : []),
      ...(disconnected ? ["CODE-FACTORY"] : ["CODE-FACTORY", "marshal", "VM-2", "QM"]).map((name, i) => ({ type: "qemu", name, node: "lab", vmid: 120 + i, status: "running" }))] });
    return send({}, 403); // including the global skills catalogue; a separate read of assignments is allowed
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const collector = new Collector(readConfig({ COLLECTOR_READ_KEY: "r".repeat(40), ARCHESTRA_URL: base,
      ARCHESTRA_KEY: "fake-arch", PROXMOX_URL: base, PROXMOX_KEY: "fake-prox" }), () => {});
    await collector.cycle();
    return JSON.parse(collector.documents!.status) as { generatedAt: string; nodes: { id: string }[] };
  } finally { server.closeAllConnections(); server.close(); }
}
