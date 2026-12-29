import type { GraphIssue, GraphStats } from "./omnigraph";

/** Metadata for the open detail panel only. Never include this in the map or a model briefing. */
export const STORAGE_ROOTS = ["baalda", "corpus", "register", "brain", "omnigraph", "vault", "proxmox", "coolify"] as const;
export type StorageRoot = typeof STORAGE_ROOTS[number];
export type StorageStatus = "ok" | "partial" | "unreadable" | "stale";
export const STORAGE_GAPS = ["denied", "unreachable", "unreadable", "limited", "hidden", "unavailable", "collections", "banks", "volumes", "not-exposed"] as const;
export type StorageGap = typeof STORAGE_GAPS[number];
export const CATALOGUE_SCOPE = {
  readable: ["Каталогът се чете", "Каталогът се чете през тази връзка"],
  "not-exposed": ["Основни данни", "Основните данни се четат; каталогът не се предлага през тази връзка"],
} as const;
/** What this read covered, not the organization/team/personal permissions of a node. */
export type CatalogueCoverage = keyof typeof CATALOGUE_SCOPE;

export interface StorageItem {
  name: string;
  category?: string;
  nodeId?: string;
  count?: number;
  countUnit?: "rows" | "nodes" | "facts" | "documents" | "notes";
  sizeBytes?: number;
  capacityBytes?: number;
  updatedAt?: string;
  availability?: "online" | "offline" | "unknown";
}
export interface StorageList {
  name: string;
  nodeId?: string;
  /** null: no verified total. A short page is not a total. */
  count: number | null;
  gap?: StorageGap;
  items: StorageItem[];
}
export interface StorageReading { groups: StorageList[]; gap?: StorageGap; graphStats?: GraphStats | null; graphIssue?: GraphIssue; listedGraphs?: number }
export type StorageSnapshot = Partial<Record<StorageRoot, StorageReading & { checkedAt: string }>>;

/** The node ids the panel may ask about. Mirrors the server gate; anything else is not a storage. */
const STORAGE_PREFIXES = ["baalda/vault", "baalda/folder", "baalda/root", "register/base", "corpus/table", "omnigraph/graph", "proxmox/host", "coolify/app"];
export function isStorageNode(id: string): boolean {
  const [root, kind, key, ...extra] = id.split("/");
  if (!(STORAGE_ROOTS as readonly string[]).includes(root ?? "")) return false;
  if (kind === undefined) return true;
  return !extra.length && !!key && STORAGE_PREFIXES.includes(`${root}/${kind}`);
}

/** Readability in his words. Never health: a readable list can still sit on a stopped service. */
export const STORAGE_STATUS_LABEL: Record<StorageStatus, string> = {
  ok: "Чете се", partial: "Чете се частично", unreadable: "Не се чете", stale: "Няма свежи данни",
};
export const COUNT_UNIT_LABEL: Record<NonNullable<StorageItem["countUnit"]>, string> = {
  rows: "редове", nodes: "възли", facts: "факта", documents: "документа", notes: "бележки",
};

export interface StorageView {
  graphStats?: GraphStats | null;
  boardUrl?: string;
  nodeId: string;
  mode: "live" | "mock";
  serverNow: string;
  summary: {
    status: StorageStatus; reason: string | null; about: string; source: string; checkedAt: string | null;
    catalogueCoverage?: CatalogueCoverage;
    count: number | null; unit: string; sizeBytes: number | null; capacityBytes: number | null; updatedAt: string | null;
    missing: Partial<Record<"count" | "sizeBytes" | "capacityBytes" | "updatedAt", string>>;
  };
  groups: (Omit<StorageList, "gap"> & {
    status: StorageStatus; reason: string | null;
    categories: { name: string; count: number }[];
  })[];
}
