// Who a person is on the stage: a colour, one of two bodies and what is on
// their head. The body and the head can be chosen. What nobody chose comes from
// the order people joined.
import {
  type FaceLook,
  type Figure,
  HEADS,
  type HeadShape,
  plainFace,
} from "./body";
import { hex, mix, type Rgb } from "./math";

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

/** What a person can choose. */
export interface Look {
  figure: Figure;
  head: HeadShape;
}

export interface Person extends Look {
  id: string;
  body: string;
  rgb: Rgb;
  /** Skin, shorts, top, shoes and soles, three numbers each, for the shader. */
  zones: Float32Array;
  hair: string;
  hairRgb: Rgb;
  hat: string;
  hatRgb: Rgb;
  /** Null leaves the head plain. */
  face: FaceLook | null;
}

/** One colour, in the few shades that make it a person in gym clothes. */
export const zonesOf = (body: string): string[] => [
  mix(body, "#FFFFFF", 0.16),
  mix(body, "#0A0E14", 0.5),
  mix(body, "#0A0E14", 0.2),
  mix(body, "#FFFFFF", 0.72),
  "#FFFFFF",
];

function person(id: string, slot: number, look: Partial<Look>): Person {
  const coat = COATS[slot % COATS.length] as Coat;
  const hair = mix(coat.body, "#0A0E14", 0.62);
  const hat = mix(coat.body, "#0A0E14", 0.36);
  const figure = look.figure ?? (slot % 2 ? "female" : "male");
  return {
    id,
    body: coat.body,
    rgb: hex(coat.body),
    zones: Float32Array.from(zonesOf(coat.body).flatMap(hex)),
    hair,
    hairRgb: hex(hair),
    hat,
    hatRgb: hex(hat),
    figure,
    face: plainFace(figure, hair),
    head: look.head ?? (HEADS[slot % HEADS.length] as HeadShape),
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
  looks?: ReadonlyMap<string, Partial<Look>>,
): Map<string, Person> {
  const out = new Map<string, Person>();
  const add = (id: string, slot: number) => {
    const look = looks?.get(id) ?? {};
    const key = `${slot}:${look.figure}:${look.head}:${id}`;
    const p = cache.get(key) ?? person(id, slot, look);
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

/** You on your own. */
export const ME = "me";
/** Everything about how you look comes from here. Nobody can choose yet, so it's what the first person gets. */
export const me = (): Person => castCrew(ME, []).get(ME) as Person;
