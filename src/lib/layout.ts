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
  /** Unoccupied positions in the last fixed row, then as many full rows as needed. */
  extra: Spot[];
  cols: number;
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
  garage: { x: 80, y: 2.5 },
  // Left: operators. Top: knowledge. Right: models. Bottom: machines. Archestra in the middle.
  spots: {
    nod: { x: 10, y: 0.5 }, brain: { x: 30, y: 0.5 }, register: { x: 50, y: 0.5 },
    corpus: { x: 70, y: 0.5 }, omnigraph: { x: 90, y: 0.5 },
    openmausbot: { x: 10, y: 1.5 }, archestra: { x: 50, y: 2 },
    "ops-scripts": { x: 73, y: 1.45 }, ninerouter: { x: 90, y: 1.5 },
    trueforge: { x: 10, y: 2.5 }, baalda: { x: 90, y: 3.5 },
    coolify: { x: 50, y: 3.5 }, proxmox: { x: 70, y: 3.5 },
  },
  extra: [{ x: 10, y: 3.5 }, { x: 30, y: 3.5 }],
  cols: 5,
  dock: { cols: 8, shown: 16, head: 0.95, row: 1.45, tail: 0.55, trunk: 37.5 },
};

export const NARROW: Plan = {
  rows: 5,
  rowRatio: 0.45,
  minRow: 10,
  garage: { x: 50, y: 3.56 },
  spots: {
    nod: { x: 17, y: 0.5 }, brain: { x: 50, y: 0.5 }, register: { x: 83, y: 0.5 },
    openmausbot: { x: 17, y: 1.5 }, archestra: { x: 50, y: 1.95 }, corpus: { x: 83, y: 1.5 },
    trueforge: { x: 17, y: 2.5 }, "ops-scripts": { x: 83, y: 2.5 },
    omnigraph: { x: 17, y: 3.5 }, ninerouter: { x: 83, y: 3.5 },
    coolify: { x: 17, y: 4.5 }, proxmox: { x: 50, y: 4.5 }, baalda: { x: 83, y: 4.5 },
  },
  extra: [],
  cols: 3,
  dock: { cols: 3, shown: 9, head: 0.7, row: 1.05, tail: 0.5, trunk: 33.3 },
};

const WORKSHOP = ["factory/codeden", "factory/unassigned", "factory/marshal"];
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
  // One dedicated row, before discovery overflow. Turning the second factory on does not move the first two.
  // Keep the taller system captions clear of the factory buildings below.
  const workshopGap = plan === WIDE ? 0.55 : 0;
  const workshop = WORKSHOP.some((id) => ids.includes(id)) ? 1.5 + workshopGap : 0;
  const fixed = plan.rows + workshop;
  let next = 0;
  // Sort so overflow systems never reshuffle when the source changes array order between loads.
  for (const id of [...ids].sort((a, b) => a.localeCompare(b))) {
    if (listOnly(id, showVault)) continue;
    const index = WORKSHOP.indexOf(id);
    if (index !== -1) {
      spots.set(id, { x: 50 + (index - 1) * (plan === NARROW ? 33 : 20), y: plan.rows + 0.6 + workshopGap });
    } else if (Object.hasOwn(plan.spots, id)) {
      spots.set(id, plan.spots[id]!);
    } else {
      const i = next++ - plan.extra.length;
      spots.set(id, i < 0 ? plan.extra[next - 1]! : {
        x: ((i % plan.cols) + 0.5) * 100 / plan.cols, y: fixed + 0.5 + Math.floor(i / plan.cols),
      });
    }
  }
  const main = fixed + Math.ceil(Math.max(0, next - plan.extra.length) / plan.cols);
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
    sign: docked.length > 0 ? ((main + SIGN_GAP + (plan === WIDE ? 0.2 : 0)) / rows) * 100 : null,
  };
}
