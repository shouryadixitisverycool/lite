// Who a person is on the stage: a colour and a head. Both come from the order
// people joined, so nobody has to choose one and nothing new is stored. The
// body itself is the same for everyone.
import { useMemo } from "react";
import { useColorScheme } from "@/ui/color-scheme";
import { useColors } from "@/ui/theme";
import { hex, mix, type Rgb } from "./math";

export const HEADS = [
  "ball",
  "block",
  "egg",
  "drop",
  "pebble",
  "ring",
] as const;
export type HeadShape = (typeof HEADS)[number];

interface Coat {
  /** The body's own colour. Cool or neutral, so the heat of real work always stands out. */
  body: string;
}

const COATS: readonly Coat[] = [
  { body: "#3558E8" }, // cobalt
  { body: "#0E9C7B" }, // jade
  { body: "#B9A06C" }, // sand
  { body: "#617184" }, // slate
  { body: "#53A9E6" }, // sky
  { body: "#7E9427" }, // moss
  { body: "#17798C" }, // lagoon
  { body: "#98A2A0" }, // stone
];

/** The colours around the figures, all from the app's theme. */
export interface Room {
  dark: boolean;
  wall: string;
  floor: string;
  shadow: string;
  ink: string;
  /** Worked muscles, and the most worked. */
  hot: string;
  hotter: string;
}

export interface Person {
  id: string;
  body: string;
  rgb: Rgb;
  head: HeadShape;
}

function person(id: string, slot: number): Person {
  const coat = COATS[slot % COATS.length] as Coat;
  return {
    id,
    body: coat.body,
    rgb: hex(coat.body),
    head: HEADS[slot % HEADS.length] as HeadShape,
  };
}

const cache = new Map<string, Person>();
/**
 * You are always first. Friends follow in id order, and ids sort by when an
 * account was made, so a new friend never changes anyone else's colour.
 */
export function castCrew(
  selfId: string,
  friendIds: readonly string[],
): Map<string, Person> {
  const out = new Map<string, Person>();
  const add = (id: string, slot: number) => {
    const key = `${slot}:${id}`;
    const p = cache.get(key) ?? person(id, slot);
    cache.set(key, p);
    out.set(id, p);
  };
  add(selfId, 0);
  [...new Set(friendIds)]
    .filter((id) => id !== selfId)
    .sort()
    .forEach((id, i) => {
      add(id, 1 + (i % (COATS.length * HEADS.length - 1)));
    });
  return out;
}

/** The theme's colours for a stage on `ground`, the page unless something else is behind it. */
export function useRoom(ground?: string): Room {
  const c = useColors();
  const dark = useColorScheme() === "dark";
  const wall = ground ?? c.background;
  return useMemo(
    () => ({
      dark,
      wall,
      floor: mix(wall, c.primary, dark ? 0.11 : 0.06),
      shadow: mix(wall, dark ? "#000000" : c.primary, dark ? 0.7 : 0.2),
      ink: c.primary,
      hot: c.accent,
      hotter: mix(c.accent, "#FFE08A", 0.45),
    }),
    [c, dark, wall],
  );
}
