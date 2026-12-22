import type { WeightUnit } from "@lite/core";
import { gramsToUnit } from "@lite/core";
import { memo } from "react";
import { Pressable, View } from "react-native";
import Svg, { Path, Rect } from "react-native-svg";
import { blockHeight, blockWidth } from "@/scene/block-size";
import { BLOCK_INK, HUES, type MuscleGroup } from "@/space/muscles";
import { Text, themedStyles, useColors } from "@/ui/theme";

const DEEP = 9;
const MIN_W = 40;
const MAX_W = 92;
const MIN_H = 30;

export interface BlockSet {
  weightG: number | null;
  reps: number | null;
}

/** "80" over "×8", without the unit: the row says kg or lb once at most. */
export function blockText(
  set: BlockSet & { durationS?: number | null; distanceM?: number | null },
  unit: WeightUnit,
): [string, string] {
  const weight =
    set.weightG !== null && set.weightG !== 0
      ? String(gramsToUnit(set.weightG, unit))
      : "";
  const reps = set.reps !== null ? `×${set.reps}` : "";
  if (weight || reps) return [weight, reps];
  if (set.durationS != null) {
    const s = set.durationS;
    return [
      s < 60
        ? `${s}s`
        : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`,
      set.distanceM != null ? `${Math.round(set.distanceM / 10) / 100}km` : "",
    ];
  }
  if (set.distanceM != null)
    return [`${Math.round(set.distanceM / 10) / 100}`, "km"];
  return ["", ""];
}

/**
 * A set in a row of sets. Solid once it's done, hollow while it's only a
 * plan. Same proportions as the block on the stage.
 */
export const SetBlock = memo(function SetBlock({
  set,
  text,
  group,
  ceiling,
  tall = 96,
  done,
  pr = false,
  here = false,
  tag,
  onPress,
  onLongPress,
  label,
  children,
}: {
  set: BlockSet;
  text: [string, string];
  group: MuscleGroup;
  /** The weight that would fill `tall`. Shared by a row, so its blocks compare. */
  ceiling: number;
  tall?: number;
  done: boolean;
  pr?: boolean;
  /** The one the stage would open on. */
  here?: boolean;
  /** "W", "D" or "F". Working sets have none. */
  tag?: string | undefined;
  onPress?: (() => void) | undefined;
  onLongPress?: (() => void) | undefined;
  /** The whole set in words, for screen readers. */
  label: string;
  children?: React.ReactNode;
}) {
  const styles = useStyles();
  const c = useColors();
  const hue = HUES[group];
  const w = Math.round(blockWidth(set.reps ?? 0, MIN_W, MAX_W));
  const h = Math.round(blockHeight(set.weightG ?? 0, ceiling, MIN_H, tall));
  const body = (
    <>
      <View style={{ width: w + DEEP, height: h + DEEP }}>
        <Svg width={w + DEEP} height={h + DEEP}>
          {done ? (
            <>
              <Path
                d={`M0 ${DEEP}L${DEEP} 0H${w + DEEP}L${w} ${DEEP}Z`}
                fill={pr ? c.pr : hue.top}
              />
              <Path
                d={`M${w} ${DEEP}L${w + DEEP} 0V${h}L${w} ${h + DEEP}Z`}
                fill={hue.side}
              />
              <Rect x={0} y={DEEP} width={w} height={h} fill={hue.front} />
              {pr ? (
                <Rect x={0} y={DEEP} width={w} height={6} fill={c.pr} />
              ) : null}
            </>
          ) : (
            <Rect
              x={1.5}
              y={DEEP + 1.5}
              width={w - 3}
              height={h - 3}
              fill="none"
              stroke={here ? c.text : hue.side}
              strokeWidth={3}
            />
          )}
        </Svg>
        <View style={[styles.face, { width: w, height: h, top: DEEP }]}>
          <Text
            style={[styles.weight, { color: done ? BLOCK_INK : c.text }]}
            maxFontSizeMultiplier={1.1}
          >
            {text[0]}
          </Text>
        </View>
        {tag ? (
          <View style={styles.tag}>
            <Text style={styles.tagText} maxFontSizeMultiplier={1}>
              {tag}
            </Text>
          </View>
        ) : null}
      </View>
      <Text
        style={[styles.reps, here && styles.here]}
        maxFontSizeMultiplier={1.1}
      >
        {text[1]}
      </Text>
      {children}
    </>
  );
  if (!onPress)
    return (
      <View style={styles.root} accessible accessibilityLabel={label}>
        {body}
      </View>
    );
  return (
    <Pressable
      onPress={onPress}
      onLongPress={onLongPress}
      accessibilityRole="button"
      accessibilityLabel={label}
      style={({ pressed }) => [styles.root, pressed && styles.pressed]}
    >
      {body}
    </Pressable>
  );
});

const useStyles = themedStyles((c) => ({
  root: { alignItems: "flex-start", justifyContent: "flex-end" },
  pressed: { opacity: 0.6 },
  face: {
    position: "absolute",
    left: 0,
    alignItems: "center",
    justifyContent: "center",
  },
  weight: { fontSize: 21, fontWeight: "800", fontVariant: ["tabular-nums"] },
  reps: {
    fontSize: 18,
    lineHeight: 22,
    fontWeight: "600",
    color: c.muted,
    fontVariant: ["tabular-nums"],
    marginTop: 2,
    minHeight: 22,
  },
  here: { color: c.text },
  tag: {
    position: "absolute",
    left: -5,
    bottom: -5,
    minWidth: 20,
    height: 20,
    paddingHorizontal: 4,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: c.text,
  },
  tagText: {
    fontSize: 14,
    lineHeight: 17,
    fontWeight: "800",
    color: c.background,
  },
}));
