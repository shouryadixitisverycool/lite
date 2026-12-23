// Who a person is on the stage: a colour and what is on their head. Both come from the order
// people joined, so nobody has to choose one and nothing new is stored. The
// body itself is the same for everyone.
import { useColorScheme } from "@/ui/color-scheme";
import type { FaceLook } from "./face";
import { hex, mix, type Rgb } from "./math";

/** Hair and hats. They say who is who at a glance, and nothing about the person. */
export const HEADS = ["crop", "bun", "cap", "curls", "tail", "beanie"] as const;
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

/** The colour of work: logged sets, warm muscles, records. Nothing else uses it. */
export const HEAT = "#FF5A2B";
export const HEAT_HIGH = "#FFC23D";
export const ON_HEAT = "#2B0B00";

/** A screen's colours. Each person's space is painted in theirs. */
export interface Room {
  dark: boolean;
  wall: string;
  floor: string;
  shadow: string;
  ink: string;
  /** Second-rank text. Still at least 4.5:1 on the wall. */
  soft: string;
  /** Raised controls. */
  pad: string;
  padDown: string;
  /** The strongest fill that isn't heat, and what sits on it. */
  solid: string;
  onSolid: string;
  /** Text and lines for heat, dark enough to read on this wall. */
  heatInk: string;
}

export interface Person {
  id: string;
  body: string;
  rgb: Rgb;
  /** Skin, shorts, top, shoes and soles, three numbers each, for the shader. */
  zones: Float32Array;
  /** Hair or hat. */
  hair: string;
  hairRgb: Rgb;
  head: HeadShape;
  /** None yet leaves the head plain. */
  face?: FaceLook | undefined;
  light: Room;
  dark: Room;
}

function room(body: string | null, dark: boolean): Room {
  if (dark) {
    const wall = body ? mix(body, "#0A0E10", 0.72) : "#171D1D";
    return {
      dark,
      wall,
      floor: body ? mix(body, "#0A0E10", 0.6) : "#232B2B",
      shadow: mix(wall, "#000000", 0.42),
      ink: "#F3F7F5",
      soft: mix(wall, "#FFFFFF", 0.66),
      pad: mix(wall, "#FFFFFF", 0.1),
      padDown: mix(wall, "#FFFFFF", 0.2),
      solid: "#F3F7F5",
      onSolid: mix(wall, "#000000", 0.2),
      heatInk: "#FF8A5E",
    };
  }
  const wall = body ? mix(body, "#FFFFFF", 0.66) : "#DCE4E1";
  const ink = body ? mix(body, "#05080C", 0.82) : "#141B1A";
  return {
    dark,
    wall,
    floor: body ? mix(body, "#FFFFFF", 0.53) : "#CBD5D1",
    shadow: body ? mix(body, "#FFFFFF", 0.3) : "#A9B6B1",
    ink,
    soft: mix(ink, wall, 0.24),
    pad: mix(wall, "#FFFFFF", 0.5),
    padDown: mix(wall, "#FFFFFF", 0.8),
    solid: ink,
    onSolid: "#FFFFFF",
    heatInk: "#9C2500",
  };
}

const NEUTRAL = { light: room(null, false), dark: room(null, true) };

/** One colour, in the few shades that make it a person in gym clothes. */
export const zonesOf = (body: string): string[] => [
  mix(body, "#FFFFFF", 0.16),
  mix(body, "#0A0E14", 0.5),
  mix(body, "#0A0E14", 0.2),
  mix(body, "#FFFFFF", 0.72),
  "#FFFFFF",
];

function person(id: string, slot: number): Person {
  const coat = COATS[slot % COATS.length] as Coat;
  const hair = mix(coat.body, "#0A0E14", 0.62);
  return {
    id,
    body: coat.body,
    rgb: hex(coat.body),
    zones: Float32Array.from(zonesOf(coat.body).flatMap(hex)),
    hair,
    hairRgb: hex(hair),
    head: HEADS[slot % HEADS.length] as HeadShape,
    light: room(coat.body, false),
    dark: room(coat.body, true),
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

/** The current light or dark version of a person's room, or the shared one for null. */
export function useRoomColors(p: Person | null): Room {
  const dark = useColorScheme() === "dark";
  const source = p ?? NEUTRAL;
  return dark ? source.dark : source.light;
}
