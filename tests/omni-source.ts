import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { Collector } from "../collector/collector.mts";
import { readConfig } from "../collector/config.mts";

// Local copy of the v0.18.1 MCP response shapes. The test writer only appends to this in-memory journal.
export async function omniSource(now: number) {
  const day = 86_400_000;
  const graphs = ["archive", "brain", "engineering", "agent-work"];
  const calls: { name: string; graph: string; branch: string; limit?: number }[] = [];
  const receipt = (n: number, time: number) => ({ graph_commit_id: `test-only-commit-${n}`, parent_commit_id: `test-only-commit-${n - 1}`,
    created_at: time * 1000 + 374, graph_branch: "main", actor_id: "principal:sync-worker", published: true, kind: "published" });
  const data = { paged: false, loop: false, missing: false, deny: false, wrapped: false, journalHang: false, pages: 0, stopped: false, journals: true, hanging: false, more: false, invalid: false, extra: 0,
    work: [receipt(3, now - 400_000), receipt(2, now - day), receipt(1, now - day * 8)] };
  const server = createServer(async (req, res) => {
    const send = (result: unknown, code = 200) => res.writeHead(code, { "content-type": "application/json" }).end(JSON.stringify(result));
    if (req.url !== "/v1/mcp/live-os-collector-2" || req.method !== "POST") return send({}, 403);
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const { id, method, params } = JSON.parse(raw);
    const result = (answer: object) => send({ jsonrpc: "2.0", id, result: answer });
    if (method === "initialize") return result({ protocolVersion: "2025-06-18" });
    if (method === "notifications/initialized") return send({}, 202);
    if (method === "tools/list") {
      if (Number(id) < 0) data.pages++;
      if (data.paged && (!params.cursor || data.loop)) return result({ tools: [{ name: "other__snapshot" }], nextCursor: "page-only-canary" });
      return result({ tools: [...(data.missing ? [] : [{ name: "omnigraph__snapshot" }]), ...(data.journals ? [{ name: "omnigraph__commits_list" }] : [])] });
    }
    const { graph, branch, limit } = params.arguments;
    if (!params.name.startsWith("omnigraph__") || data.stopped) return result({ isError: true });
    if (params.name === "omnigraph__graphs") return result({ structuredContent: { graphs: graphs.map((graph_id) => ({ graph_id, display_name: graph_id })) } });
    calls.push({ name: params.name, graph, branch, limit });
    if (data.hanging || (data.journalHang && params.name === "omnigraph__commits_list")) return;
    if (data.deny) return send({}, 403);
    if (params.name === "omnigraph__snapshot") {
      const [a, b, links] = ({ "agent-work": [18 + data.extra, 7, 12 + data.extra], engineering: [32, 8, 0],
        brain: [270, 11, 94], archive: [94, 5, 147] } as Record<string, number[]>)[graph]!;
      const datasets = [["node", "WorkItem", a], ["node", "Actor", b], ["edge", "depends_on", links]].map(([entity_kind, type, entity_count]) => ({
        entity_kind, entity_count: data.invalid && graph === "engineering" ? null : entity_count,
        type_name: graph === "brain" ? "HiddenPrivateType" : type, dataset_path: "private-path-canary" }));
      const manifest = { graph_branch: "main", graph_manifest_version: 12, internal_schema_version: 3, datasets };
      return result(data.wrapped ? { content: [{ type: "text", text: JSON.stringify({ result: manifest }) }] } : { structuredContent: manifest });
    }
    if (params.name !== "omnigraph__commits_list") return result({ isError: true });
    const commits = graph === "agent-work" ? data.work : [receipt(1, now - (graph === "engineering" ? 9 : 32) * day)];
    const answer = { commits, head_commit_id: commits[0]?.graph_commit_id,
      next_page_token: data.more && graph === "agent-work" ? "opaque-page-canary" : undefined };
    return result({ content: [{ type: "text", text: JSON.stringify(answer) }] });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const collector = (dir?: string) => new Collector(readConfig({ COLLECTOR_READ_KEY: "r".repeat(40), ARCHESTRA_URL: url,
    ARCHESTRA_KEY: "fake-arch", STATE_DIRECTORY: dir }), () => {});
  return { data, calls, receipt, collector, close: () => { server.closeAllConnections(); server.close(); } };
}
