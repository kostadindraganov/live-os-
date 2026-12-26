import { Color } from "three";
import { glazeOf } from "../miniature";
import type { Site } from "./plan";

const PORCELAIN = 0xffffff, STEEL = 0x7186a8, COBALT = 0x0047ab, BLOCKED = 0xd92d20;
const PEG = { affected: STEEL, snoozed: STEEL, active: COBALT, blocked: BLOCKED, stopped: STEEL, ok: 0x9baec9, unknown: STEEL, not_connected: 0xd5dfed };
const circle = Math.PI * 2;

export type Shape = "block" | "trim" | "drum" | "dome" | "slope" | "ring" | "peg";
export type Stamp = (shape: Shape, tint: number, x: number, y: number, z: number,
  width: number, height: number, depth: number, rx?: number, ry?: number, rz?: number) => void;

/** Each miniature uses a 100 × 100 slab. Local elevations start at its top, not at the box centre. */
export function building(site: Site, stamp: Stamp) {
  const { node: { id }, state, active, unit, pegs } = site;
  const unlinked = state === "not_connected";
  const glaze = unlinked ? 0xe3eaf4 : state === "unknown" || state === "stopped" ? 0xa0aec8 : new Color(glazeOf(id)).getHex();
  const ink = unlinked ? 0xa3b1c6 : new Color(glaze).multiplyScalar(0.26).getHex();
  const light = new Color(glaze).lerp(new Color(PORCELAIN), 0.5).getHex();
  const lip = state === "blocked" ? BLOCKED : active ? COBALT : 0xb1c2db;
  const box = (paint: number, x: number, z: number, floor: number, w: number, d: number, h: number, turn = 0, tilt = 0) =>
    stamp(Math.min(w, d, h) <= 4 ? "trim" : "block", paint, x, floor + h / 2, z, w, h, d, 0, turn, tilt);
  const drum = (paint: number, x: number, z: number, floor: number, r: number, h: number) =>
    stamp("drum", paint, x, floor + h / 2, z, r * 2, h, r * 2);
  const ring = (paint: number, x: number, z: number, y: number, r: number) =>
    stamp("ring", paint, x, y, z, r, r, r, Math.PI / 2);

  box(lip, 0, 0, -12, 97, 97, 8);
  box(PORCELAIN, 0, 0, -6, 100, 100, 6);
  box(0xd7e1f0, 0, 0, 0, 80, 80, 0.5);
  box(0xf2f6ff, 0, 0, 0.5, 76, 76, 0.5);
  pegs.forEach((signal, i) => {
    const [x, z]: [number, number] = i < 6 ? [-36 + 13 * i, 43] : [43, 29 - (i - 6) * 13];
    stamp("peg", PEG[signal], x, 3, z, 9.2, 6, 9.2);
  });

  if (unit) {
    box(glaze, 0, 0, 1, 68, 59, 28);
    box(ink, 0, 30, 10, 43, 2, 7);
    box(light, 0, 0, 29, 49, 45, 9);
    for (const x of [-14, 14]) drum(ink, x, 0, 38, 7, 24);
    return;
  }

  switch (id) {
    case "archestra": // The central turbine hall. Porcelain vanes around a glazed spindle.
      drum(ink, 0, 0, 1, 38, 7);
      drum(glaze, 0, 0, 8, 39, 16);
      for (let i = 0; i < 16; i++) {
        const a = i * circle / 16;
        box(light, Math.sin(a) * 38, Math.cos(a) * 38, 8, 3, 5, 16, a);
      }
      drum(PORCELAIN, 0, 0, 24, 41, 4);
      drum(ink, 0, 0, 28, 35, 4);
      ring(glaze, 0, 0, 33, 33);
      for (let i = 0; i < 10; i++) {
        const a = i * circle / 10;
        box(PORCELAIN, Math.sin(a) * 22, Math.cos(a) * 22, 32, 8, 16, 9, a + 0.39, 0.28);
      }
      drum(glaze, 0, 0, 32, 13, 18);
      ring(light, 0, 0, 50, 12);
      drum(ink, 0, 0, 50, 8, 4);
      break;
    case "brain": // Observatory and meridian.
      drum(glaze, 0, 0, 1, 35, 16);
      drum(ink, 0, 0, 17, 33, 6);
      ring(PORCELAIN, 0, 0, 24, 34);
      stamp("dome", glaze, 0, 24, 0, 63, 68, 63);
      stamp("ring", light, 0, 23, 0, 32, 36, 32, 0, -0.28);
      break;
    case "register": // Offset ledgers with spine tabs.
      for (let i = 0; i < 4; i++) {
        const x = i % 2 ? 4 : -4;
        box(glaze, x, 0, 1 + i * 13, 64, 54, 13);
        box(PORCELAIN, x, 27, 5 + i * 13, 45, 2, 5);
        box(ink, x + 32, 7, 4 + i * 13, 2, 17, 6);
      }
      break;
    case "corpus": // Fluted data silo, with three distinct storage tiers.
      for (let i = 0; i < 3; i++) {
        drum(ink, 0, 0, 1 + 18 * i, 28, 6);
        drum(glaze, 0, 0, 7 + 18 * i, 34, 12);
        ring(light, 0, 0, 18 + 18 * i, 33);
      }
      drum(light, 0, 0, 55, 22, 2);
      break;
    case "omnigraph": // Bridge links between four stair towers.
      for (const sign of [-1, 1]) {
        box(ink, 0, sign * 22, 15, 44, 7, 7);
        box(ink, sign * 22, 0, 15, 7, 44, 7);
        for (const side of [-1, 1]) {
          const h = 39 - sign * 5 - side * 10;
          box(glaze, side * 22, sign * 22, 1, 24, 24, h);
          box(light, side * 22, sign * 22, h + 1, 17, 17, 3);
        }
      }
      break;
    case "ninerouter":
      box(glaze, 0, 0, 1, 74, 48, 16);
      for (const i of [-1, 0, 1]) {
        const h = 40 - i * 16;
        drum(ink, 22 * i, 0, 17, 10, h);
        drum(glaze, 22 * i, 0, 19, 11, h - 5);
        ring(light, 22 * i, 0, 17 + h, 10);
      }
      break;
    case "baalda": // Open book on a lectern.
      box(ink, 0, 0, 1, 65, 50, 16);
      for (const side of [-1, 1]) {
        box(glaze, 18 * side, 0, 17, 39, 57, 11, 0, side * 0.35);
        box(light, 17 * side, 0, 27, 35, 53, 4, 0, side * 0.35);
        for (const z of [-10, 2, 14]) box(glaze, 17 * side, z, 31, 23, 4, 2, 0, side * 0.35);
      }
      break;
    case "factory/codeden": // Three coding bays under stepped skylights.
      for (const i of [-1, 0, 1]) {
        const h = 32 - 8 * i;
        box(glaze, 23 * i, 0, 1, 22, 58, h);
        box(light, 23 * i, 0, h + 1, 19, 52, 5);
        box(ink, 23 * i, 29, 8, 14, 2, h - 15);
        for (const z of [-18, 0, 18]) box(ink, 23 * i + 11, z, h - 9, 2, 12, 6);
      }
      break;
    case "factory/marshal": // Round control tower over two workshops.
      drum(ink, -16, -16, 1, 16, 51);
      drum(glaze, -16, -16, 52, 21, 9);
      drum(light, -16, -16, 61, 15, 4);
      for (const x of [-17, 17]) {
        box(glaze, x, 9, 1, 32, 40, 24);
        stamp("slope", light, x, 32, 9, 32, 14, 40);
        box(ink, x, 29, 1, 18, 2, 16);
      }
      break;
    case "trueforge":
      box(ink, -27, -26, 1, 14, 14, 64);
      box(glaze, -27, -26, 60, 18, 18, 9);
      box(glaze, 0, 4, 1, 65, 47, 30);
      stamp("slope", light, 0, 42, 4, 49, 24, 69, 0, Math.PI / 2);
      box(ink, 32, 4, 1, 3, 22, 22);
      box(ink, 0, 28, 13, 48, 2, 8);
      break;
    case "nod":
      drum(glaze, 0, 0, 1, 29, 8);
      drum(light, 0, 0, 9, 12, 42);
      drum(glaze, 0, 0, 51, 23, 6);
      drum(ink, 0, 0, 57, 19, 13);
      stamp("dome", glaze, 0, 70, 0, 44, 20, 44);
      break;
    case "openmausbot":
      for (const side of [-1, 1]) {
        const h = 36 - 9 * side;
        box(glaze, side * 19, 0, 1, 34, 41, h);
        box(ink, side * 19, 21, h - 18, 28, 4, 12);
        for (const dx of [-6, 6]) box(PORCELAIN, side * 19 + dx, 23, h - 15, 4, 2, 6);
        drum(light, side * 19, 0, h + 1, 7, 7);
      }
      break;
    case "ops-scripts":
      box(glaze, 0, 0, 1, 72, 51, 26);
      for (const x of [-24, 0, 24]) {
        stamp("slope", glaze, x, 35, 0, 24, 18, 54);
        box(ink, x, 26, 11, 17, 2, 7);
      }
      break;
    case "coolify":
      for (const z of [-16, 16]) for (let i = 0; i < 2; i++) {
        if (i === 1 && z > 0) continue;
        box(i ? light : glaze, 0, z, 1 + i * 21, 65, 29, 21);
        for (let x = -25; x < 30; x += 10) box(ink, x, z + 15, 5 + i * 21, 3, 2, 13);
        box(ink, 33, z, 4 + i * 21, 2, 20, 15);
      }
      break;
    case "proxmox":
      for (const side of [-1, 1]) {
        const count = side < 0 ? 5 : 4;
        box(glaze, side * 18, 0, 1, 30, 46, count * 12 + 5);
        for (let i = 0; i < count; i++) box(ink, side * 18, 23, 6 + i * 12, 21, 2, 6);
      }
      break;
    case "vault":
      box(glaze, 0, -4, 1, 67, 53, 52);
      stamp("drum", ink, 0, 27, 25, 41, 7, 41, Math.PI / 2);
      stamp("ring", light, 0, 27, 29, 19, 19, 19);
      for (let i = 0; i < 3; i++) box(PORCELAIN, 0, 30, 25, 23, 3, 4, 0, i * Math.PI / 3);
      break;
    default: // A newly discovered station.
      box(glaze, 0, 0, 1, 65, 54, 19);
      box(ink, 0, -6, 20, 56, 28, 31);
      box(light, 0, 9, 26, 43, 2, 17);
  }
}
