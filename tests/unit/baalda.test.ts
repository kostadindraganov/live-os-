import { afterEach, expect, it, vi } from "vitest";
import { baaldaSummary } from "../../collector/baalda.mts";
import { Collector } from "../../collector/collector.mts";
import { readConfig } from "../../collector/config.mts";
import { SnapshotKeeper } from "@/server/keepers";

afterEach(() => { vi.unstubAllGlobals(); });
const vault = { vaultId: "test-vault", name: "kokikillara" };
const direct = new Map(Object.entries({
  "": 2, Dashboards: 6, Factory: 2, "Factory/00-System": 4, "Factory/Archive": 0, "Factory/Decisions-Drafts": 0,
  "Factory/Handoffs": 0, "Factory/Image": 1, "Factory/Inbox": 1, "Factory/Projects": 0, "Factory/Prompting": 6,
  "Factory/Research": 17, "Factory/Runbooks": 1, "Factory/SEO": 1, "Factory/Templates": 4, "Factory/YouTube": 2,
  Personal: 6, Templates: 18,
}));
const paths = [...direct.keys()].filter(Boolean);
const folders = paths.map((path, i) => ({ path, folderId: `f${i}`, name: path.split("/").at(-1),
  parentId: path.includes("/") ? `f${paths.indexOf("Factory")}` : null })).reverse();
const note = (n: number, folder = "") => ({ docId: `PRIVATE-ID-${n}`, title: "PRIVATE-TITLE", content: "PRIVATE-CONTENT",
  relPath: `${folder ? `${folder}/` : ""}PRIVATE-FILE-${n}${n < 47 ? ".md" : n < 62 ? ".html" : n < 69 ? ".json" : n === 69 ? ".py" : ""}` });
const stats = (row?: { stats?: { label: string; value: string }[] }) => Object.fromEntries((row?.stats ?? []).map(s => [s.label, s.value]));

it("publishes only direct folder totals with an intact tree, empty folders and a separate root", async () => {
  const notes = [...direct].flatMap(([path, count]) => Array<string>(count).fill(path)).map((path, i) => note(i, path));
  const calls: { name: string; arguments: Record<string, unknown> }[] = [];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    if (!url.includes("/v1/mcp/")) return new Response(null, { status: 403 });
    const { id, method, params } = JSON.parse(String(init.body));
    if (id == null) return new Response(null, { status: 202 });
    if (method === "tools/call" && params.name.startsWith("baalda__")) calls.push(params);
    const structuredContent = params.name === "baalda__list_vaults" ? { results: [vault] }
      : params.name === "baalda__list_folders" ? { results: folders }
      : params.name === "baalda__list_notes" ? params.arguments.cursor
        ? { results: notes.slice(36), nextCursor: null } : { results: notes.slice(0, 36), nextCursor: "PRIVATE-CURSOR" }
      : {};
    return Response.json({ jsonrpc: "2.0", id, result: { structuredContent } });
  });
  const log: string[] = [];
  const c = new Collector(readConfig({ COLLECTOR_READ_KEY: "r".repeat(40), ARCHESTRA_URL: "http://127.0.0.1", ARCHESTRA_KEY: "test" }), s => log.push(s));
  await c.cycle();
  expect(calls.filter(c => c.name === "baalda__list_folders")).toHaveLength(1);
  expect(calls.filter(c => c.name === "baalda__list_notes").map(c => c.arguments)).toEqual([
    { vaultId: vault.vaultId, limit: 500 }, { vaultId: vault.vaultId, limit: 500, cursor: "PRIVATE-CURSOR" },
  ]);
  const site = new SnapshotKeeper(); site.ingest(JSON.parse(c.documents!.status));
  expect(site.rejected).toBe(0);
  const nodes = site.view().nodes.filter(n => n.id === "baalda" || n.id.startsWith("baalda/"));
  const root = nodes.find(n => n.id === "baalda"), store = nodes.find(n => n.parentId === "baalda");
  expect(stats(root)).toMatchObject({ Хранилища: "1", Бележки: "71", Папки: "17", Табла: "15", "Markdown (md)": "47", JSON: "7", "Python (py)": "1", "Без разширение": "1" });
  expect(stats(store)).toMatchObject({ Бележки: "71", Папки: "17", Табла: "15" });
  expect(nodes).toHaveLength(20); // system, vault, 17 folders and the virtual root category
  for (const [path, n] of direct) {
    let current = store;
    for (const part of (path || "В корена").split("/")) current = nodes.find(r => r.parentId === current?.id && r.label === part);
    expect(current?.stats, path).toEqual([{ label: "Бележки", value: String(n) }]);
  }
  expect(JSON.stringify(c.documents) + JSON.stringify(nodes) + log.join(" ")).not.toMatch(/PRIVATE-|docId|relPath|nextCursor/);
});

it("reads past three pages, with no Personal descendants and no synthetic empty counts after a bad cursor", async () => {
  const privateTree = [{ folderId: "p", name: "Personal", path: "Personal", parentId: null },
    { folderId: "c", name: "PRIVATE-SUBFOLDER", path: "Personal/PRIVATE-SUBFOLDER", parentId: "p" }];
  let pages = 0;
  const data = await baaldaSummary([vault], async (_id, cursor) => {
    pages++; const offset = Number(cursor ?? 0);
    return [{ results: Array.from({ length: offset < 1500 ? 500 : 1 }, (_, i) => note(offset + i, "Personal/PRIVATE-SUBFOLDER")),
      nextCursor: offset < 1500 ? String(offset + 500) : null }, privateTree];
  });
  expect(pages).toBe(4);
  expect(data?.children).toHaveLength(2);
  expect(stats(data?.children[1])).toEqual({ Бележки: "1501" });
  expect(JSON.stringify(data)).not.toContain("PRIVATE-");
  const broken = await baaldaSummary([vault], async () => [{ results: [note(0)], nextCursor: "stuck" }, folders]);
  expect(stats(broken).Бележки).toBe("Не се чете");
  expect(broken?.children.slice(1).every(r => stats(r).Бележки === "Не се чете")).toBe(true);
});

it("limits detailed reads to five vaults, never reports a partial sum or treats denied folders as zero", async () => {
  const read = vi.fn(async () => [{ results: [note(0)], nextCursor: null }, new Error("PRIVATE-FAILURE")]);
  const result = await baaldaSummary([...Array.from({ length: 6 }, (_, i) => ({ vaultId: `v${i}`, name: `V${i}` })), vault], read);
  expect(read).toHaveBeenCalledTimes(5);
  expect(stats(result)).toMatchObject({ Хранилища: "7", Бележки: "Не се чете", Папки: "Не се чете" });
  expect(stats(result?.children.find(r => r.label === vault.name))).toMatchObject({ Бележки: "1", Папки: "Не се чете" });
  expect(JSON.stringify(result)).not.toContain("PRIVATE-");
});
