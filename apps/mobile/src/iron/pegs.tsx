import type { WeightUnit } from "@lite/core";
import { gramsToUnit } from "@lite/core";
import { View } from "react-native";
import { themedStyles, useColors } from "@/ui/theme";
import { loadBar, loadColor, plateSpec } from "./load";

export interface PegSet {
  weightG: number | null;
  reps: number | null;
  pr?: boolean;
}

const HIDDEN = {
  importantForAccessibility: "no-hide-descendants",
  accessibilityElementsHidden: true,
  pointerEvents: "none",
} as const;

const GAP = 5;
/** The narrowest a peg gets when there's room. */
const LEAST = 16;

/** How wide a set's disc is, 0 to 1. The same curve in 2D and 3D, so a workout keeps its shape. */
export const discRadius = (grams: number | null): number =>
  grams === null || grams <= 0
    ? 0.26
    : Math.min(1, 0.26 + 0.74 * (grams / 160_000) ** 0.62);

/** How tall: one rep, one slice. */
export const discHeight = (reps: number | null): number =>
  Math.min(20, Math.max(1, reps ?? 1));

/**
 * A workout from the side. Each peg is an exercise and each disc a set: wide
 * is heavy, tall is many reps, brass is a PR. So the ink on screen is the
 * volume, and you learn to know a session by its outline.
 */
export function Pegs({
  pegs,
  height,
  unit,
  align = "flex-start",
  max = 8,
  fit,
}: {
  pegs: readonly (readonly PegSet[])[];
  height: number;
  unit: WeightUnit;
  align?: "flex-start" | "center" | "flex-end";
  max?: number;
  /** The width there is. Discs slim down to stay inside it. */
  fit?: number;
}) {
  const styles = useStyles();
  const c = useColors();
  const shown = pegs.slice(0, max);
  const tallest = Math.max(
    24,
    ...shown.map((p) => p.reduce((n, s) => n + discHeight(s.reps), 0)),
  );
  const slice = (height - 10) / tallest;
  const full = Math.min(height * 0.8, 58);
  const span = (w: number, least: number) =>
    shown.reduce(
      (n, p) => n + Math.max(least, ...p.map((s) => w * discRadius(s.weightG))),
      GAP * (shown.length - 1),
    );
  const over = fit === undefined ? 0 : span(full, LEAST) - fit;
  const gaps = GAP * (shown.length - 1);
  const squeeze =
    over > 0
      ? Math.max(0.3, ((fit ?? 0) - gaps) / (span(full, LEAST) - gaps))
      : 1;
  const wide = full * squeeze;
  const least = LEAST * squeeze;
  return (
    <View {...HIDDEN} style={[styles.pegs, { height, justifyContent: align }]}>
      {shown.map((sets, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: pegs are positional
        <View key={i} style={[styles.peg, { minWidth: least }]}>
          <View style={[styles.post, { height }]} />
          {[...sets].reverse().map((s, j) => (
            <View
              // biome-ignore lint/suspicious/noArrayIndexKey: discs are positional
              key={j}
              style={{
                width: wide * discRadius(s.weightG),
                height: Math.max(2, discHeight(s.reps) * slice - 1.5),
                marginBottom: 1.5,
                borderRadius: 1.5,
                backgroundColor: s.pr
                  ? c.pr
                  : s.weightG
                    ? loadColor(s.weightG, unit)
                    : c.muted,
              }}
            />
          ))}
          <View style={[styles.foot, { minWidth: least }]} />
        </View>
      ))}
    </View>
  );
}

/** A loaded bar from the side. */
export function BarSide({
  grams,
  unit,
  height,
  width,
}: {
  grams: number;
  unit: WeightUnit;
  height: number;
  width: number;
}) {
  const styles = useStyles();
  const { plates } = loadBar(
    gramsToUnit(grams, unit),
    unit === "kg" ? [20] : [45],
    unit,
  );
  const side = (flip: boolean) => (
    <View style={[styles.side, flip && styles.flip]}>
      <View style={[styles.collar, { height: height * 0.24 }]} />
      {plates.slice(0, 7).map((v, i) => {
        const p = plateSpec(v, unit);
        return (
          <View
            // biome-ignore lint/suspicious/noArrayIndexKey: plates are positional
            key={i}
            style={{
              width: Math.max(3, height * p.t * 0.42),
              height: height * p.r,
              borderRadius: 2,
              marginRight: 1,
              backgroundColor: p.color,
            }}
          />
        );
      })}
      <View style={[styles.sleeve, { height: height * 0.11 }]} />
    </View>
  );
  return (
    <View {...HIDDEN} style={[styles.bar, { width, height }]}>
      {side(true)}
      <View style={[styles.shaft, { height: Math.max(3, height * 0.08) }]} />
      {side(false)}
    </View>
  );
}

const useStyles = themedStyles((c) => ({
  pegs: { flexDirection: "row", alignItems: "flex-end", gap: GAP },
  peg: { alignItems: "center", justifyContent: "flex-end" },
  post: {
    position: "absolute",
    bottom: 0,
    width: 3,
    borderRadius: 1.5,
    backgroundColor: c.secondary,
  },
  foot: {
    alignSelf: "stretch",
    height: 3,
    borderRadius: 1,
    backgroundColor: c.muted,
  },
  bar: { flexDirection: "row", alignItems: "center" },
  side: { flexDirection: "row", alignItems: "center" },
  flip: { transform: [{ scaleX: -1 }] },
  collar: {
    width: 4,
    borderRadius: 1,
    backgroundColor: c.muted,
    marginRight: 1,
  },
  sleeve: { width: 12, backgroundColor: c.muted, borderRadius: 1 },
  shaft: { flex: 1, backgroundColor: c.muted },
}));
