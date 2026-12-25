/** Baalda is a notes catalogue, not a credential store. Only folder rows and counters leave here. */
import { createHash } from "node:crypto";
import { scrub } from "../src/server/scrub.ts";
import type { Row } from "./readers.mts";

type Json = Record<string, unknown>;
type Fetch = (vaultId: string, cursor?: string) => Promise<unknown[]>;
const object = (v: unknown): v is Json => !!v && typeof v === "object" && !Array.isArray(v) && !(v instanceof Error);
const label = (s: unknown): s is string => typeof s === "string" && !!s.trim() && s.length <= 60 &&
  !/[\\/\u0000-\u001f]/.test(s) && s !== "." && s !== ".." && scrub(s) === s;
const stat = (label: string, n?: number) => ({ label, value: n === undefined ? "Не се чете" : String(n) });
const personal = (path: string) => /^Personal(?:\/|$)/i.test(path);
const types = () => ({ md: 0, html: 0, json: 0, py: 0, none: 0, other: 0 });
type Types = ReturnType<typeof types>;
const labels: Record<keyof Types, string> = { md: "Markdown (md)", html: "Табла", json: "JSON", py: "Python (py)", none: "Без разширение", other: "Други типове" };
const stats = (notes?: number, folders?: number, ext?: Types) => [stat("Бележки", notes), stat("Папки", folders),
  ...(ext ? (Object.keys(labels) as (keyof Types)[]).filter(k => k !== "other" || ext.other).map(k => stat(labels[k], ext[k])) : [])];

function rows(v: unknown, field: string) {
  const a = Array.isArray(v) ? v : object(v) && !v.error && v.success !== false ? v[field] ?? v.results : null;
  return Array.isArray(a) && a.every(object) ? a as Json[] : undefined;
}

/** The parent chain and the folder paths must agree, including when children arrive before parents. */
function foldersOf(value: unknown, vault: string) {
  const folders = rows(value, "folders");
  if (!folders || (object(value) && value.nextCursor)) return;
  const byPath = new Map<string, { id: string; name: string; parent: unknown; key: string }>();
  const keys = new Set<string>();
  for (const f of folders) {
    if (typeof f.path !== "string" || typeof f.folderId !== "string" || !f.folderId || !label(f.name)) return;
    const path = f.path.replace(/^\/+|\/+$/g, "");
    if (path.split("/").at(-1) !== f.name || byPath.has(path) || keys.has(f.folderId)) return;
    const id = "baalda/folder/" + createHash("sha256").update(JSON.stringify([vault, f.folderId])).digest("hex").slice(0, 24);
    keys.add(f.folderId);
    byPath.set(path, { id, name: f.name, parent: f.parentId, key: f.folderId });
  }
  const tree = [];
  for (const [path, f] of byPath) {
    const parent = path.includes("/") ? byPath.get(path.slice(0, path.lastIndexOf("/"))) : null;
    if (parent === undefined || (f.parent ?? null) !== (parent?.key ?? null)) return;
    // Personal is a single count even if it contains more folders.
    if (parent && personal(path)) continue;
    tree.push({ id: f.id, parentId: parent?.id ?? vault, label: f.name, path });
  }
  return tree;
}

/** Consume the cursor to exhaustion, retaining no rows. A broken page must not turn into an empty folder. */
async function countNotes(first: unknown, vaultId: string, fetch: Fetch) {
  const byFolder = new Map<string, number>(), ext = types();
  const seen = new Set<string>(), cursors = new Set<string>();
  const deadline = Date.now() + 45_000;
  let page = first;
  for (;;) {
    const notes = rows(page, "results");
    if (!notes) return;
    for (const n of notes) {
      if (typeof n.relPath !== "string" || !n.relPath || n.relPath.endsWith("/") || n.permission === "none") return;
      const key = typeof n.docId === "string" && n.docId ? n.docId : n.relPath;
      if (seen.has(key)) return;
      seen.add(key);
      const path = n.relPath.replace(/^\/+/, ""), slash = path.lastIndexOf("/");
      const folder = slash < 0 ? "" : path.slice(0, slash);
      const category = personal(folder) ? "Personal" : folder;
      byFolder.set(category, (byFolder.get(category) ?? 0) + 1);
      const dot = path.lastIndexOf(".");
      const suffix = dot <= slash + 1 ? "" : path.slice(dot + 1).toLowerCase();
      if (suffix === "md" || suffix === "html" || suffix === "json" || suffix === "py") ext[suffix]++;
      else if (suffix) ext.other++;
      else ext.none++;
    }
    const cursor = object(page) ? page.nextCursor : undefined;
    if (cursor == null || cursor === "") {
      if (cursor === undefined && notes.length >= 500) return; // a naked full page is ambiguous
      return { count: seen.size, byFolder, ext };
    }
    if (typeof cursor !== "string" || cursor.length > 4096 || cursors.has(cursor) || !notes.length || Date.now() > deadline) return;
    cursors.add(cursor);
    [page] = await fetch(vaultId, cursor);
  }
}

async function inspect(vaultId: string, name: string, fetch: Fetch) {
  const id = `baalda/vault/${vaultId}`;
  const [first, folders] = await fetch(vaultId).catch(() => []);
  const tree = foldersOf(folders, id);
  const notes = await countNotes(first, vaultId, fetch).catch(() => undefined);
  const paths = new Set(tree?.map(f => f.path));
  const complete = !!tree && !!notes && [...notes.byFolder.keys()].every(p => !p || paths.has(p));
  const children: Row[] = [{ id, parentId: "baalda", label: name, kind: "store", state: "ok",
    stats: stats(notes?.count, tree?.length, notes?.ext), ...(!complete && { issues: 1, unproven: true,
      about: !tree ? "Папките не се четат през Archestra." : "Не се потвърждава пълният брой на бележките по папки." }) }];
  for (const f of tree ?? []) children.push({ id: f.id, parentId: f.parentId, label: f.label, kind: "store", state: "ok",
    stats: [stat("Бележки", complete ? notes.byFolder.get(f.path) ?? 0 : undefined)] });
  const root = notes?.byFolder.get("");
  if (root) children.push({ id: `baalda/root/${vaultId}`, parentId: id, label: "В корена", kind: "store", state: "ok", stats: [stat("Бележки", root)] });
  return { children, complete, notes: notes?.count, folders: tree?.length, ext: notes?.ext };
}

export async function baaldaSummary(value: unknown, fetch: Fetch) {
  const vaults = rows(value, "vaults");
  if (!vaults || (object(value) && value.nextCursor)) return;
  const order = (v: Json) => Number(v.name === "kokikillara");
  const visible = vaults.toSorted((a, b) => order(b) - order(a)).flatMap(v => typeof v.vaultId === "string" &&
    /^[a-z0-9][a-z0-9._:-]{0,79}$/i.test(v.vaultId) && label(v.name) ? [{ id: v.vaultId, name: v.name }] : []);
  const read = await Promise.all(visible.slice(0, 5).map(v => inspect(v.id, v.name, fetch)));
  const all = read.length === vaults.length;
  const notes = all && read.every(r => r.notes !== undefined) ? read.reduce((s, r) => s + r.notes!, 0) : undefined;
  const folders = all && read.every(r => r.folders !== undefined) ? read.reduce((s, r) => s + r.folders!, 0) : undefined;
  const ext = types();
  for (const r of read) if (r.ext) for (const k of Object.keys(ext) as (keyof Types)[]) ext[k] += r.ext[k];
  const children = read.flatMap(r => r.children);
  for (const v of visible.slice(5)) children.push({ id: `baalda/vault/${v.id}`, parentId: "baalda", label: v.name, kind: "store",
    state: "ok", about: "Детайлите не са прочетени. Проверяват се до пет хранилища.", stats: stats() });
  return { state: "ok" as const, stats: [stat("Хранилища", vaults.length), ...stats(notes, folders, notes === undefined ? undefined : ext)],
    issues: !all || read.some(r => !r.complete) ? 1 : 0, children };
}
