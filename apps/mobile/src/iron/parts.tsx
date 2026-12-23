// Pieces several screens share: numbers, set tokens, workout rows, day pucks.
import { formatWeight, type WeightUnit } from "@lite/core";
import type { ReactNode } from "react";
import { Pressable, View } from "react-native";
import type { ReactionSummary } from "@/friends/logic";
import { clockLabel, distanceLabel, namesLabel } from "@/friends/logic";
import { Haptic } from "@/ui/haptic";
import { Text, themedStyles, useColors } from "@/ui/theme";
import { Glyph, type GlyphName } from "./glyph";
import { bare, loadColor } from "./load";
import { type PegSet, Pegs } from "./pegs";

/** A big number and the word for it. The word is small, the number isn't. */
export function Num({
  value,
  label,
  size = 40,
  brass = false,
  say = `${label}: ${value}`,
}: {
  value: string;
  label: string;
  /** What a screen reader says, when "label: value" doesn't read well. */
  say?: string;
  size?: number;
  brass?: boolean;
}) {
  const styles = useStyles();
  const c = useColors();
  return (
    <View accessible accessibilityLabel={say}>
      <Text
        style={{
          fontSize: size,
          // Room for the tail of a "g", taken back outside the box.
          lineHeight: size * 1.2,
          marginVertical: size * -0.08,
          fontWeight: "800",
          color: brass ? c.brass : c.text,
        }}
        numberOfLines={1}
        maxFontSizeMultiplier={1.2}
      >
        {value}
      </Text>
      <Text style={styles.label}>{label}</Text>
    </View>
  );
}

export interface TokenSet {
  weightG: number | null;
  reps: number | null;
  durationS: number | null;
  distanceM: number | null;
}

/** A logged set as a stamped tag: the stripe is its plate, brass is a PR. */
export function SetToken({
  set,
  unit,
  letter,
  pr = false,
  prLabel,
  rpe,
  bell,
}: {
  set: TokenSet;
  unit: WeightUnit;
  /** "W", "D", "F", or a number for a working set, which isn't shown. */
  letter: string;
  pr?: boolean;
  prLabel?: string | undefined;
  rpe?: string | null;
  /** Friends' PRs can be rung. */
  bell?:
    | { summary: ReactionSummary; label: string; onPress: () => void }
    | undefined;
}) {
  const styles = useStyles();
  const c = useColors();
  const { weightG, reps } = set;
  const main =
    weightG !== null && reps !== null
      ? `${bare(weightG, unit)}×${reps}`
      : weightG !== null
        ? bare(weightG, unit)
        : reps !== null
          ? `×${reps}`
          : null;
  const text =
    [
      main,
      set.durationS !== null ? clockLabel(set.durationS) : null,
      set.distanceM !== null ? distanceLabel(set.distanceM) : null,
    ]
      .filter(Boolean)
      .join(" ") || "Done";
  const spoken = [
    `Set ${letter}`,
    weightG !== null ? formatWeight(weightG, unit) : null,
    reps !== null ? `${reps} reps` : null,
    set.durationS !== null ? clockLabel(set.durationS) : null,
    set.distanceM !== null ? distanceLabel(set.distanceM) : null,
    rpe,
    pr ? `PR${prLabel ? `, ${prLabel}` : ""}` : null,
  ]
    .filter(Boolean)
    .join(", ");
  const ink = pr ? c.onBrass : c.text;
  // The weight is already the biggest thing on the tag. Other records say which.
  const record = pr && !prLabel?.startsWith("Weight") ? prLabel : null;
  return (
    <View style={[styles.token, pr && styles.tokenPr]}>
      <View
        style={[
          styles.stripe,
          { backgroundColor: weightG ? loadColor(weightG, unit) : c.muted },
        ]}
      />
      <View accessible accessibilityLabel={spoken} style={styles.tokenBody}>
        <Text style={[styles.tokenText, { color: ink }]}>
          {/^\d+$/.test(letter) ? "" : `${letter} `}
          {text}
        </Text>
        {(rpe || record) && (
          <Text style={[styles.tokenSmall, { color: pr ? ink : c.muted }]}>
            {[record, rpe].filter(Boolean).join(" ")}
          </Text>
        )}
      </View>
      {bell && <Bell {...bell} on={pr} />}
    </View>
  );
}

/** Ring the bell on a friend's PR. Rung by you, it's filled in. */
export function Bell({
  summary,
  label,
  onPress,
  on = false,
}: {
  summary: ReactionSummary;
  label: string;
  onPress: () => void;
  /** It sits on brass. */
  on?: boolean;
}) {
  const styles = useStyles();
  const c = useColors();
  const who = namesLabel(summary.names);
  const mine = summary.reactedByMe;
  const ink = mine ? c.onPrimary : on ? c.onBrass : c.text;
  return (
    <Pressable
      onPress={() => {
        if (!mine) Haptic.bell();
        onPress();
      }}
      hitSlop={6}
      accessibilityRole="button"
      accessibilityState={{ selected: mine }}
      accessibilityLabel={
        mine ? `Take back your bell for ${label}` : `Ring the bell for ${label}`
      }
      accessibilityHint={who ? `Rung by ${who}` : undefined}
      style={({ pressed }) => [
        styles.bell,
        mine && { backgroundColor: c.primary },
        pressed && styles.tilt,
      ]}
    >
      <Glyph name="bell" size={24} color={ink} />
      {summary.count > 0 && (
        <Text style={[styles.bellCount, { color: ink }]}>{summary.count}</Text>
      )}
    </Pressable>
  );
}

const PILE = 118;

/** One workout in a list. You know it by its pile. */
export function WorkoutRow({
  pegs,
  title,
  when,
  value,
  who,
  prCount = 0,
  bells = 0,
  unit,
  onPress,
  accessibilityLabel,
}: {
  pegs: readonly (readonly PegSet[])[];
  title: string;
  when: string | null;
  value: string | null;
  who?: string;
  prCount?: number;
  bells?: number;
  unit: WeightUnit;
  onPress: () => void;
  accessibilityLabel: string;
}) {
  const styles = useStyles();
  const c = useColors();
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      style={({ pressed }) => [styles.row, pressed && styles.sunk]}
    >
      <View style={styles.pile}>
        <Pegs pegs={pegs} height={68} unit={unit} max={6} fit={PILE} />
      </View>
      <View style={styles.flex}>
        <Text style={styles.rowTitle} numberOfLines={1}>
          {who ?? title}
        </Text>
        <Text style={styles.rowMeta} numberOfLines={1}>
          {who && <Text style={styles.rowWhat}>{title}</Text>}
          {who && when ? "\u2003" : ""}
          {when}
        </Text>
        <View style={styles.marks}>
          {prCount > 0 && <Brass count={prCount} />}
          {bells > 0 && (
            <>
              <Glyph name="bell" size={18} color={c.muted} />
              <Text style={styles.rowMeta}>{bells}</Text>
            </>
          )}
        </View>
      </View>
      {value && <Text style={styles.rowValue}>{value}</Text>}
    </Pressable>
  );
}

/** How many PRs, as brass discs. */
export function Brass({ count }: { count: number }) {
  const styles = useStyles();
  if (count === 0) return null;
  return (
    <View
      style={styles.brassRow}
      accessible
      accessibilityLabel={`${count} ${count === 1 ? "PR" : "PRs"}`}
    >
      {Array.from({ length: Math.min(5, count) }, (_, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: identical marks
        <View key={i} style={styles.brass} />
      ))}
      {count > 5 && <Text style={styles.rowMeta}>{count}</Text>}
    </View>
  );
}

/** Which days were trained: a full disc for yes, an empty peg hole for no. */
export function Pucks({
  days,
  label,
  size = 26,
}: {
  days: readonly {
    key: string;
    letter?: string;
    on: boolean;
    today?: boolean;
  }[];
  label: string;
  size?: number;
}) {
  const styles = useStyles();
  const c = useColors();
  return (
    <View style={styles.pucks} accessible accessibilityLabel={label}>
      {days.map((d) => (
        <View key={d.key} style={styles.day}>
          <View
            style={{
              width: size,
              height: size,
              borderRadius: size / 2,
              alignItems: "center",
              justifyContent: "center",
              backgroundColor: d.on ? c.text : c.well,
              borderWidth: d.today ? 3 : 0,
              borderColor: c.text,
            }}
          >
            <View
              style={{
                width: size * 0.24,
                height: size * 0.24,
                borderRadius: size,
                backgroundColor: d.on ? c.background : c.secondary,
              }}
            />
          </View>
          {d.letter !== undefined && (
            <Text style={[styles.letter, d.today && { color: c.text }]}>
              {d.letter}
            </Text>
          )}
        </View>
      ))}
    </View>
  );
}

/** A plain line you can press: a shape, a word, maybe a value. */
export function Line({
  glyph,
  label,
  detail,
  onPress,
  right,
  accessibilityLabel,
}: {
  glyph: GlyphName;
  label: string;
  detail?: string | null | undefined;
  onPress?: (() => void) | undefined;
  right?: ReactNode;
  accessibilityLabel?: string;
}) {
  const styles = useStyles();
  const c = useColors();
  const body = (
    <>
      <Glyph name={glyph} size={28} color={c.text} />
      <View style={styles.flex}>
        <Text style={styles.lineText} numberOfLines={1}>
          {label}
        </Text>
        {detail ? (
          <Text style={styles.rowMeta} numberOfLines={2}>
            {detail}
          </Text>
        ) : null}
      </View>
      {right}
      {onPress && <Glyph name="next" size={22} color={c.muted} />}
    </>
  );
  if (!onPress) return <View style={styles.line}>{body}</View>;
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={
        accessibilityLabel ?? [label, detail].filter(Boolean).join(". ")
      }
      style={({ pressed }) => [styles.line, pressed && styles.sunk]}
    >
      {body}
    </Pressable>
  );
}

const useStyles = themedStyles((c) => ({
  flex: { flex: 1 },
  label: { fontSize: 17, color: c.muted },
  token: {
    minHeight: 48,
    borderRadius: 8,
    flexDirection: "row",
    alignItems: "center",
    overflow: "hidden",
    backgroundColor: c.well,
  },
  tokenPr: { backgroundColor: c.pr },
  stripe: { width: 7, alignSelf: "stretch" },
  tokenBody: { paddingHorizontal: 10 },
  tokenText: { fontSize: 22, lineHeight: 25, fontWeight: "800" },
  tokenSmall: { fontSize: 15, lineHeight: 17 },
  bell: {
    minWidth: 48,
    minHeight: 48,
    paddingHorizontal: 10,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 4,
  },
  bellCount: { fontSize: 20, fontWeight: "800" },
  tilt: { transform: [{ rotate: "-14deg" }] },
  row: { flexDirection: "row", alignItems: "center", gap: 14, minHeight: 92 },
  sunk: { transform: [{ translateY: 2 }], opacity: 0.8 },
  pile: { width: PILE, alignItems: "flex-start" },
  rowTitle: { fontSize: 24, lineHeight: 27, fontWeight: "800" },
  rowWhat: { fontSize: 18, fontWeight: "800" },
  rowMeta: { fontSize: 18, color: c.muted },
  rowValue: { fontSize: 26, fontWeight: "800" },
  marks: { flexDirection: "row", alignItems: "center", gap: 6, minHeight: 18 },
  brassRow: { flexDirection: "row", gap: 3, alignItems: "center" },
  brass: { width: 13, height: 13, borderRadius: 7, backgroundColor: c.pr },
  pucks: { flexDirection: "row", justifyContent: "space-between" },
  day: { alignItems: "center", gap: 3 },
  letter: { fontSize: 16, color: c.muted },
  line: { minHeight: 60, flexDirection: "row", alignItems: "center", gap: 16 },
  lineText: { fontSize: 22 },
}));
