// The crew figure, small and flat: the same outline as the 3D one, for lists.
import { MUSCLES } from "@lite/core";
import { memo } from "react";
import Svg, { Circle, Ellipse, G, Path, Rect } from "react-native-svg";
import { MINI } from "@/stage/mini-paths";
import { HEAT, HEAT_HIGH, type HeadShape, type Person } from "@/stage/people";
import { bestSide, type Heat } from "./heat";

interface Petal {
  d: string;
  x: number;
  y: number;
}

/** Each blob on its own with its middle, so it can grow from there. */
function petals(d: string): Petal[] {
  return d
    .split("Z")
    .filter(Boolean)
    .map((part) => {
      const n = (part.match(/-?\d+(\.\d+)?/g) ?? []).map(Number);
      let x = 0;
      let y = 0;
      for (let i = 0; i + 1 < n.length; i += 2) {
        x += n[i] as number;
        y += n[i + 1] as number;
      }
      const c = n.length / 2 || 1;
      return { d: `${part}Z`, x: x / c, y: y / c };
    });
}
const PETALS = (["front", "back"] as const).reduce(
  (out, side) => {
    out[side] = Object.entries(MINI[side].muscles).map(([m, d]) => ({
      index: (MUSCLES as readonly string[]).indexOf(m),
      petals: petals(d),
    }));
    return out;
  },
  {} as Record<"front" | "back", { index: number; petals: Petal[] }[]>,
);

function HeadPath({ shape, color }: { shape: HeadShape; color: string }) {
  switch (shape) {
    case "ball":
      return <Circle cx={20} cy={10.4} r={6.8} fill={color} />;
    case "block":
      return <Rect x={14} y={4} width={12} height={12.6} rx={3} fill={color} />;
    case "egg":
      return <Ellipse cx={20} cy={8.9} rx={5.7} ry={8.3} fill={color} />;
    case "drop":
      return (
        <Path
          d="M20 .4C22.500 4 26.500 6.400 26.500 10.600a6.500 6.500 0 0 1-13 0C13.500 6.400 17.500 4 20 .4Z"
          fill={color}
        />
      );
    case "pebble":
      return <Ellipse cx={20} cy={10.8} rx={8.5} ry={5.5} fill={color} />;
    case "ring":
      return (
        <Circle
          cx={20}
          cy={10.2}
          r={5}
          fill="none"
          stroke={color}
          strokeWidth={4.2}
        />
      );
  }
}

/** A person from far away. Decorative: say what it means on the thing around it. */
export const MiniBody = memo(function MiniBody({
  person,
  heat,
  size = 64,
  side,
  crop,
  faded = false,
}: {
  person: Person;
  heat: Heat;
  /** Height in points. */
  size?: number | undefined;
  side?: "front" | "back" | undefined;
  /** Only the part the heat is on, so a lift reads at a glance. */
  crop?: boolean | undefined;
  faded?: boolean | undefined;
}) {
  const view = side ?? bestSide(heat);
  const box = crop ? cropOf(heat) : { y: 0, h: 100 };
  return (
    <Svg
      width={size * (crop ? 1 : 0.42)}
      height={size}
      viewBox={
        crop ? `${20 - box.h / 2} ${box.y} ${box.h} ${box.h}` : "-1 0 42 100"
      }
      opacity={faded ? 0.35 : 1}
    >
      <HeadPath shape={person.head} color={person.body} />
      <Path d={MINI[view].body} fill={person.body} />
      {PETALS[view].map(({ index, petals: blobs }) => {
        const h = heat[index] ?? 0;
        if (h < 0.03) return null;
        const k = 0.6 + 0.45 * h;
        return blobs.map((p) => (
          <G
            key={`${index}-${p.x}-${p.y}`}
            transform={`translate(${p.x} ${p.y}) scale(${k}) translate(${-p.x} ${-p.y})`}
          >
            <Path d={p.d} fill={HEAT} />
            {h > 0.7 && (
              <G
                transform={`translate(${p.x} ${p.y}) scale(0.45) translate(${-p.x} ${-p.y})`}
              >
                <Path d={p.d} fill={HEAT_HIGH} />
              </G>
            )}
          </G>
        ));
      })}
    </Svg>
  );
});

/** Upper body, legs, or all of it. */
function cropOf(heat: Heat): { y: number; h: number } {
  const legs = [
    "abductors",
    "adductors",
    "calves",
    "glutes",
    "hamstrings",
    "quadriceps",
  ];
  let low = 0;
  let high = 0;
  heat.forEach((h, i) => {
    if (h < 0.3) return;
    if (legs.includes(MUSCLES[i] ?? "")) low += h;
    else high += h;
  });
  if (low > 0 && high > 0) return { y: 0, h: 100 };
  return low > 0 ? { y: 44, h: 56 } : { y: 0, h: 56 };
}

/** Just a head: who, in the least space there is. */
export function Head({
  person,
  size = 24,
  off,
}: {
  person: Person;
  size?: number | undefined;
  off?: boolean;
}) {
  return (
    <Svg
      width={size}
      height={size}
      viewBox="10.500 0 19 19"
      opacity={off ? 0.35 : 1}
    >
      <HeadPath shape={person.head} color={person.body} />
    </Svg>
  );
}
