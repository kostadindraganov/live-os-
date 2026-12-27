/** Where each system stands. Percent across, "rows" down. Hand-placed so the map never reshuffles. */
export interface Spot { x: number; y: number }
type Positions = Record<string, Spot>;

export interface Plan {
  rows: number;
  /** Row height as a share of the map width, so the whole map scales as one drawing. */
  rowRatio: number;
  /** The least height of a row, in rem. The text does not shrink with the map, so on a small map the rows need this much. */
  minRow: number;
  spots: Positions;
  garage: Spot;
  /** Free places for newly discovered systems. The extra row appears only when used. */
  extra: Spot[];
  extraRows: number;
  /** The row of small MCP units under the systems, on a road that starts at Archestra. */
  dock: {
    cols: number;
    /** How many are shown before "show all". */
    shown: number;
    /** Heights, in rows of the main map. */
    head: number;
    row: number;
    /** Room under the last row, for its names. */
    tail: number;
    /** Where the road runs down: a gap between columns both above and in the dock. */
    trunk: number;
  };
}

export const WIDE: Plan = {
  rows: 4,
  rowRatio: 0.172,
  minRow: 8.5,
  garage: { x: 90, y: 2.5 },
  // Left: operators. Top: knowledge. Right: models. Bottom: machines. Archestra in the middle.
  spots: {
    nod: { x: 10, y: 0.5 }, brain: { x: 30, y: 0.5 }, register: { x: 50, y: 0.5 },
    corpus: { x: 70, y: 0.5 }, omnigraph: { x: 90, y: 0.5 },
    openmausbot: { x: 10, y: 1.5 }, archestra: { x: 50, y: 2 },
    "ops-scripts": { x: 73, y: 1.45 }, ninerouter: { x: 90, y: 1.5 },
    trueforge: { x: 10, y: 2.5 }, baalda: { x: 90, y: 3.5 },
    "factory/unassigned": { x: 30, y: 3.4 }, coolify: { x: 50, y: 3.5 }, proxmox: { x: 70, y: 3.5 },
  },
  extra: [
    { x: 10, y: 3.5 },
    { x: 10, y: 4.5 }, { x: 30, y: 4.5 }, { x: 50, y: 4.5 }, { x: 70, y: 4.5 }, { x: 90, y: 4.5 },
    { x: 10, y: 5.5 }, { x: 30, y: 5.5 }, { x: 50, y: 5.5 }, { x: 70, y: 5.5 }, { x: 90, y: 5.5 },
    { x: 10, y: 6.5 },
  ],
  extraRows: 3,
  dock: { cols: 8, shown: 16, head: 0.75, row: 0.85, tail: 0.4, trunk: 37.5 },
};

export const NARROW: Plan = {
  rows: 5,
  rowRatio: 0.45,
  minRow: 10,
  garage: { x: 50, y: 3.5 },
  spots: {
    nod: { x: 17, y: 0.5 }, brain: { x: 50, y: 0.5 }, register: { x: 83, y: 0.5 },
    openmausbot: { x: 17, y: 1.5 }, archestra: { x: 50, y: 1.95 }, corpus: { x: 83, y: 1.5 },
    trueforge: { x: 17, y: 2.5 }, "ops-scripts": { x: 83, y: 2.5 },
    omnigraph: { x: 17, y: 3.5 }, ninerouter: { x: 83, y: 3.5 },
    coolify: { x: 17, y: 4.5 }, proxmox: { x: 50, y: 4.5 }, baalda: { x: 83, y: 4.5 },
  },
  extra: [
    { x: 17, y: 5.5 }, { x: 50, y: 5.5 }, { x: 83, y: 5.5 },
    { x: 17, y: 6.5 }, { x: 50, y: 6.5 }, { x: 83, y: 6.5 },
    { x: 17, y: 7.5 }, { x: 50, y: 7.5 }, { x: 83, y: 7.5 },
    { x: 17, y: 8.5 }, { x: 50, y: 8.5 }, { x: 83, y: 8.5 },
  ],
  extraRows: 4,
  dock: { cols: 3, shown: 9, head: 0.6, row: 0.72, tail: 0.35, trunk: 33.3 },
};

export const MAX_EXTRA = 12;
/** The vault has no permanent place. Showing its summary is an explicit owner choice. */
export const listOnly = (id: string, showVault = false) => id === "vault" && !showVault;
/** Between the last row of systems and the sign of the dock, in rows. */
const SIGN_GAP = 0.25;

export interface Placed {
  rows: number;
  /** x and y in percent of the whole map. */
  spots: Map<string, Spot>;
  /** Top of the dock's sign, in percent. null without MCP units. */
  sign: number | null;
}

export function place(plan: Plan, ids: string[], units: string[] = [], showAll = false, showVault = false): Placed {
  const spots = new Map<string, Spot>();
  const factories = ["factory/codeden", "factory/marshal"].filter((id) => ids.includes(id));
  let next = 0;
  for (const id of ids) {
    if (factories.includes(id) || listOnly(id, showVault) || (plan === NARROW && id === "factory/unassigned")) continue;
    const spot = plan.spots[id] ?? (next < MAX_EXTRA ? plan.extra[next++] : undefined);
    if (spot) spots.set(id, spot);
  }
  const lowest = Math.max(plan.rows, ...[...spots.values()].map((s) => Math.ceil(s.y + 0.5)));
  let main = Math.min(lowest, plan.rows + plan.extraRows);
  // Either side of the hub on a wide map. On a phone they share one row, even if one is parked.
  for (const id of factories) {
    const left = id === "factory/codeden";
    // Leave the right-hand station below ops-scripts when both factories are running.
    spots.set(id, plan === WIDE ? { x: left ? 27 : 73, y: left ? 2 : 2.35 } : { x: left ? 25 : 75, y: main + 0.5 });
  }
  if (plan === NARROW && factories.length) main++;
  if (plan === NARROW && ids.includes("factory/unassigned")) {
    spots.set("factory/unassigned", { x: 50, y: main + 0.5 });
    main++;
  }
  const { cols, shown, head, row, tail } = plan.dock;
  const docked = showAll ? units : units.slice(0, shown);
  docked.forEach((id, i) => spots.set(id, {
    x: ((i % cols) + 0.5) * (100 / cols),
    y: main + head + (Math.floor(i / cols) + 0.5) * row,
  }));
  const rows = docked.length > 0 ? main + head + Math.ceil(docked.length / cols) * row + tail : main;
  return {
    rows,
    spots: new Map([...spots].map(([id, s]) => [id, { x: s.x, y: (s.y / rows) * 100 }])),
    sign: docked.length > 0 ? ((main + SIGN_GAP) / rows) * 100 : null,
  };
}
