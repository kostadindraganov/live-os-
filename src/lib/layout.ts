/** Where each system stands. Percent across, "rows" down. Hand-placed so the map never reshuffles. */
export interface Spot { x: number; y: number }
type Positions = Record<string, Spot>;

export interface Plan {
  rows: number;
  /** Row height as a share of the map width, so the whole map scales as one drawing. */
  rowRatio: number;
  spots: Positions;
  /** Free places for newly discovered systems. The extra row appears only when used. */
  extra: Spot[];
  extraRows: number;
}

export const WIDE: Plan = {
  rows: 4,
  rowRatio: 0.172,
  // Left: operators. Top: knowledge. Right: models. Bottom: machines. Archestra in the middle.
  spots: {
    nod: { x: 10, y: 0.5 }, brain: { x: 30, y: 0.5 }, register: { x: 50, y: 0.5 },
    corpus: { x: 70, y: 0.5 }, omnigraph: { x: 90, y: 0.5 },
    openmausbot: { x: 10, y: 1.5 }, archestra: { x: 50, y: 2 }, ninerouter: { x: 90, y: 1.5 },
    trueforge: { x: 10, y: 2.5 }, baalda: { x: 90, y: 2.5 },
    "ops-scripts": { x: 30, y: 3.5 }, coolify: { x: 50, y: 3.5 }, proxmox: { x: 70, y: 3.5 }, vault: { x: 90, y: 3.5 },
  },
  extra: [{ x: 10, y: 3.5 }, { x: 50, y: 4.5 }],
  extraRows: 1,
};

export const NARROW: Plan = {
  rows: 5,
  rowRatio: 0.4,
  spots: {
    nod: { x: 17, y: 0.5 }, brain: { x: 50, y: 0.5 }, register: { x: 83, y: 0.5 },
    openmausbot: { x: 17, y: 1.5 }, archestra: { x: 50, y: 1.95 }, corpus: { x: 83, y: 1.5 },
    trueforge: { x: 17, y: 2.5 }, omnigraph: { x: 83, y: 2.5 },
    "ops-scripts": { x: 17, y: 3.5 }, vault: { x: 50, y: 3.5 }, ninerouter: { x: 83, y: 3.5 },
    coolify: { x: 17, y: 4.5 }, proxmox: { x: 50, y: 4.5 }, baalda: { x: 83, y: 4.5 },
  },
  extra: [{ x: 17, y: 5.5 }, { x: 50, y: 5.5 }],
  extraRows: 1,
};

export const MAX_EXTRA = 2;

export function place(plan: Plan, ids: string[]): { rows: number; spots: Map<string, Spot> } {
  const extras = ids.filter((id) => !plan.spots[id]).slice(0, MAX_EXTRA);
  const spots = new Map<string, Spot>();
  const used: Spot[] = [];
  for (const id of ids) {
    const spot = plan.spots[id] ?? plan.extra[extras.indexOf(id)];
    if (!spot) continue;
    spots.set(id, spot);
    used.push(spot);
  }
  const rows = used.some((s) => s.y > plan.rows) ? plan.rows + plan.extraRows : plan.rows;
  return {
    rows,
    spots: new Map([...spots].map(([id, s]) => [id, { x: s.x, y: (s.y / rows) * 100 }])),
  };
}
