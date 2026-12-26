import { fallback, rod } from "./fallback";
import {
  hex,
  type Instance,
  join,
  type MeshData,
  type Surface,
  shade,
} from "./geometry";
import type { V3 } from "./math";
import { ironPack, type PartName } from "./pack";
import { kettleColor, type PlateSpec } from "./plates";

export type Model =
  | { kind: "bar"; ez?: boolean; label?: string }
  | { kind: "plate"; spec: PlateSpec }
  | { kind: "clip" }
  | { kind: "dumbbell"; weight: number; heavy: number }
  | { kind: "kettlebell"; kg: number; label: string }
  | { kind: "ball"; weight: number; heavy: number }
  | { kind: "band"; heavy: number }
  | { kind: "slab"; label: string; on: boolean; dark?: boolean }
  | { kind: "rod"; length: number }
  | { kind: "pin" }
  | { kind: "hook" }
  | { kind: "shelf"; length: number; ends: readonly number[] };

export const SHAFT = 5.8;
/** A curl bar is shorter, and all of its bends sit between the sleeves. */
export const EZ_SHAFT = 4.4;
export const SLEEVE = 1.95;
/** How far a rack upright reaches from the bar it holds. */
export const HOOK = {
  x: 0.25,
  top: -1.1,
  bottom: 0.93,
  back: -0.95,
  front: 0.35,
};

/** Props are in metres, anchored at the grip rather than the loader's centre. */
export type HeldModel =
  | { kind: "shaft"; ez: boolean }
  | { kind: "sleeve"; length: number }
  | { kind: "handWeight"; heavy: number; label: string; dark?: boolean }
  | { kind: "handBell"; heavy: number; color: string; label: string }
  | Extract<Model, { kind: "plate" }>;

export const modelKey = (m: Model | HeldModel): string => JSON.stringify(m);
const finish = (
  color: string,
  metal = 0,
  rough = 0.45,
  brightness = 1,
): Surface => ({
  color: shade(hex(color), brightness),
  metal,
  rough,
});
// Same order as the Blender material slots. The last four vary with weight.
const fixed = [
  finish("#D6DCE0", 0.92, 0.19),
  finish("#A7B0B9", 0.65, 0.36),
  finish("#717A83", 0.47, 0.62),
  finish("#424851", 0.29, 0.49),
  finish("#25282E", 0, 0.76),
  finish("#101216", 0, 0.86),
  finish("#EFB010"),
];
const light = finish("#F7F6F1", 0, 0.57);
const dark = finish("#171A1D", 0, 0.6);
const unit: V3 = [1, 1, 1];
const origin: V3 = [0, 0, 0];

export function buildModel(m: Model | HeldModel): MeshData {
  const pack = ironPack() ?? fallback();
  const parts: Instance[] = [];
  const surfaces = [...fixed, light, dark, light, light];
  function enamel(color: string) {
    surfaces[7] = finish(color);
    surfaces[8] = finish(color, 0, 0.56, 0.67);
  }
  function add(
    name: PartName,
    at: V3 = origin,
    scale: V3 = unit,
    front = false,
    bore = 0,
  ) {
    parts.push({
      part: pack[name],
      at,
      scale,
      front,
      bore,
      morph:
        name === "band" && m.kind === "band"
          ? { wide: pack.wide, weight: m.heavy }
          : undefined,
    });
  }
  /** A label faces +X on a plate, +Z on a bell. Fit long custom sizes too. */
  function stamp(
    label: string,
    at: V3,
    height: number,
    width: number,
    color = light,
    face: "right" | "left" | "inverted" | "front" = "right",
  ) {
    if (!label || !/^[0-9.]+$/.test(label)) return;
    surfaces[10] = color;
    const chars = [...label];
    const advances = chars.map((c) =>
      c === "." ? 0.36 : c === "1" ? 0.59 : 0.78,
    );
    const total = advances.reduce((a, b) => a + b, 0);
    const size = Math.min(height, width / total);
    const advanceScale = face === "inverted" || face === "left" ? -size : size;
    let pen = -total / 2;
    for (const [i, c] of chars.entries()) {
      const advance = advances[i] as number;
      const offset = (pen + advance / 2) * advanceScale;
      const [x, y, z] = at;
      add(
        `digit${c}` as PartName,
        face === "front" ? [x + offset, y, z] : [x, y, z - offset],
        [1, face === "inverted" ? -size : size, advanceScale],
        face === "front",
      );
      pen += advance;
    }
  }
  switch (m.kind) {
    case "bar": {
      const length = m.ez ? EZ_SHAFT : SHAFT;
      for (const d of [1, -1]) {
        const at: V3 = [d === 1 ? 0 : -length, 0, 0];
        add("sleeve", at, [d, 1, 1]);
        add(m.ez ? "curl" : "straight", m.ez ? [-length / 2, 0, 0] : at, [
          d,
          1,
          1,
        ]);
      }
      if (m.label) stamp(m.label, [1.975, 0, 0], 0.091, 0.131);
      break;
    }
    case "shaft":
      for (const d of [1, -1]) {
        if (m.ez) add("curlGrip", origin, [(d * 0.6) / 0.58, 1, 1]);
        else
          add(
            "straight",
            [d * 0.6, 0, 0],
            [(d * 0.6) / 2.9, 0.014 / 0.079, 0.014 / 0.079],
          );
      }
      break;
    case "sleeve":
      add("sleeve", origin, [m.length / 1.98, 0.225, 0.225]);
      break;
    case "plate": {
      const { color, r, t, value } = m.spec;
      enamel(color);
      const hub = r > 0.7 ? 0.28 : 0.171;
      const lip = 0.855 * r;
      const mark = ["#E9E7E1", "#EFB010", "#A9AFB5"].includes(color)
        ? dark
        : light;
      for (const d of [1, -1]) {
        const middle: V3 = [t / 2, 0, 0];
        add("rim", middle, [4 * t * d, r, r], false, hub);
        add(r > 0.7 ? "hub" : "bushing", middle, [4 * t * d, 1, 1]);
        stamp(
          String(value),
          [0.88 * t, (-d * (hub + lip)) / 2, 0],
          0.7 * (lip - hub),
          0.84 * r,
          mark,
          d < 0 ? "inverted" : "right",
        );
      }
      break;
    }
    case "handWeight":
    case "dumbbell": {
      const held = m.kind === "handWeight";
      // The figure shader has much less fill light than the loader.
      if (held && m.dark) surfaces[4] = finish("#4E535B", 0, 0.76);
      const r = held ? 0.045 + m.heavy * 0.05 : 0.4 + m.heavy * 0.62;
      const w = held ? r * 1.4 : 0.34 + m.heavy * 0.62;
      const gap = held ? 0.06 : 0.46;
      const grip = held ? 0.014 / 0.092 : 1;
      for (const d of [1, -1]) {
        add("handle", origin, [(d * gap) / 0.46, grip, grip]);
        add("head", [d * gap, 0, 0], [d * w, r, r]);
        const label = held ? m.label : m.weight > 0 ? String(m.weight) : "";
        if (held || d === 1)
          stamp(
            label,
            [d * (gap + 0.966 * w), 0, 0],
            r * 0.73,
            r * 1.17,
            light,
            d < 0 ? "left" : "right",
          );
      }
      break;
    }
    case "handBell":
    case "kettlebell": {
      const held = m.kind === "handBell";
      const r = held
        ? 0.07 + 0.045 * m.heavy
        : 0.5 + 0.36 * Math.min(1, Math.sqrt(m.kg / 48));
      const y = held ? r + 0.055 : 0;
      enamel(held ? m.color : kettleColor(m.kg));
      add("bell", [0, y, 0], [r, r, r]);
      const s = held ? 0.15 : 1;
      for (const d of [1, -1])
        add("arch", [0, held ? 0 : -r - 0.44, 0], [d * s, s, s]);
      if (held || m.kg > 0)
        stamp(m.label, [0, y, 0.71 * r], 0.65 * r, 1.02 * r, light, "front");
      break;
    }
    case "ball": {
      const r = 0.62 + 0.42 * m.heavy;
      add("ball", origin, [r, r, r]);
      if (m.weight > 0)
        stamp(
          String(m.weight),
          [0, 0, 0.71 * r],
          0.73 * r,
          1.12 * r,
          light,
          "front",
        );
      break;
    }
    case "band":
      enamel(
        m.heavy > 0.55
          ? "#1D1F21"
          : m.heavy > 0.4
            ? "#1F8A4C"
            : m.heavy > 0.25
              ? "#1D58B7"
              : "#C8202B",
      );
      if (m.heavy > 0.55) {
        surfaces[8] = finish("#969DA7", 0, 0.68);
        if (!ironPack()) surfaces[7] = finish("#555B64");
      }
      add("band");
      break;
    case "slab":
      surfaces[9] = m.on
        ? finish("#CDD1D5", m.dark ? 0.1 : 0.58, 0.4)
        : (fixed[3] as Surface);
      surfaces[3] = m.on
        ? finish("#A9AFB5", 0.27, 0.52)
        : (fixed[4] as Surface);
      add("slab");
      stamp(
        m.label,
        [-0.839, 0, 0.412],
        0.161,
        0.558,
        m.on ? light : finish("#ADB4BC"),
        "front",
      );
      break;
    case "shelf":
      add("rail", origin, [m.length, 1, 1]);
      for (const x of m.ends) add("leg", [x, 0, 0]);
      break;
    case "rod":
      parts.push({
        part: rod,
        at: origin,
        scale: [1, m.length, 1],
        front: false,
        bore: 0,
      });
      break;
    default:
      add(m.kind);
  }
  return join(parts, surfaces);
}
