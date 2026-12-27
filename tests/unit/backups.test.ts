import { readFileSync } from "node:fs";
import { afterEach, expect, it, vi } from "vitest";
import { machineBackups } from "../../collector/backups.mts";
import { type Backups, sizeText, wayBack } from "@/lib/backups";
import { readBackups } from "@/server/backups";

const T0 = Date.parse("2026-12-25T20:00:00Z");
afterEach(() => vi.unstubAllGlobals());
const base: Backups = { machine: "ok", file: "ok", covered: ["brain"], rows: [], restores: [] };
const backup = { nodeId: "brain", kind: "file" as const, at: "2026-12-25T01:00:00Z", where: "NAS", checkedAt: "2026-12-25T06:00:00Z", source: "x" };

it("yes only after a real try, no only when every place was read", () => {
  const test = (ok: boolean, testedAt = "2026-12-20T10:00:00Z") => ({ nodeId: "brain", testedAt, ok, source: "x" });
  const answer = (b: Partial<Backups> | null, id = "brain") => wayBack(id, b && { ...base, ...b }).answer;
  expect(answer({ rows: [backup], restores: [test(true)] })).toBe("untested"); // pre-dates the newest copy
  const recent = test(true, "2026-12-25T02:00:00Z");
  expect(answer({ rows: [backup], restores: [recent] })).toBe("tested");
  expect(wayBack("brain", { ...base, rows: [backup], restores: [recent] }).text).toContain("Конкретното копие не е потвърдено");
  expect(answer({ rows: [backup] })).toBe("untested");
  expect(answer({ rows: [backup], restores: [test(true), test(false, "2026-12-24T10:00:00Z")] })).toBe("failed");
  expect(answer({})).toBe("none");
  for (const gap of [{ machine: "partial" as const }, { file: "missing" as const }, { covered: [] }]) expect(answer(gap)).toBe("unknown");
  expect(answer(null)).toBe("unknown");
  expect([sizeText(8_400_000_000), sizeText(640_000)]).toEqual(["8,4 GB", "640 KB"]);
});

it("takes the documented example, and one bad row means the file is not whole", () => {
  const { rows } = JSON.parse(/```json\n([\s\S]*?)```/.exec(readFileSync("docs/BACKUPS.md", "utf8"))![1]!);
  const doc = { machine: "ok", file: "ok", covered: [], rows };
  expect(readBackups(doc, T0)).toMatchObject({ file: "ok", rows: { length: 1 }, restores: { length: 1 } });
  expect(readBackups({ ...doc, rows: [...rows, { nodeId: "brain" }] }, T0)?.file).toBe("unreadable");
  expect(readBackups(undefined, T0)).toBeNull();
});

it("Proxmox: the newest of each known guest, a shared storage once, and an unreadable storage is never \"none\"", async () => {
  let broken = false;
  const asked: string[] = [];
  vi.stubGlobal("fetch", async (url: string) => {
    asked.push(url);
    if (url.includes("type=storage")) return Response.json({ data: [
      { storage: "nas", node: "amd", shared: 1, content: "backup" }, { storage: "nas", node: "len", shared: 1, content: "backup" },
      { storage: "local", node: "len", content: "iso,backup" }, { storage: "disks", node: "amd", content: "rootdir" },
    ] });
    if (url.includes("/local/") && broken) return new Response("", { status: 403 });
    const at = url.includes("/local/") ? 200 : 100;
    return Response.json({ data: [{ vmid: 143, ctime: at, size: 5, volid: "x" }, { vmid: 999, ctime: 900, size: 5 }] });
  });
  const read = machineBackups({ url: "https://pve.invalid", key: "k" }, new Map([[143, ["brain"]]]));
  expect(await read(T0)).toMatchObject({ state: "ok", rows: [{ nodeId: "brain", at: "1970-01-01T00:03:20.000Z", where: "Proxmox, local" }] });
  expect(asked).toHaveLength(3);
  broken = true;
  expect(await read(T0 + 3_600_000)).toMatchObject({ state: "partial", rows: [{ where: "Proxmox, nas" }] });
});
