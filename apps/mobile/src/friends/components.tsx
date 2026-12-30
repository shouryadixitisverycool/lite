import { REACTION_EMOJI, type ReactionEmoji } from "@lite/core";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { Animated, View } from "react-native";
import { spaceUnit } from "@/history/logic";
import { Icon, type IconName } from "@/ui/icon";
import { useLargeText } from "@/ui/large-text";
import { Pressable } from "@/ui/pressable";
import { useReduceMotion } from "@/ui/reduce-motion";
import { Text, themedStyles } from "@/ui/theme";
import { type ReactionSummary, reactedLabel } from "./logic";

export { Button } from "@/ui/button";

/** The accent "training now" dot. A soft ring pulses around it unless reduce motion is on. */
export function LiveDot({ size = 10 }: { size?: number }) {
  const styles = useStyles();
  const reduce = useReduceMotion() !== false;
  const pulse = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    if (reduce) return;
    const loop = Animated.loop(
      Animated.timing(pulse, {
        toValue: 1,
        duration: 1600,
        useNativeDriver: true,
      }),
    );
    loop.start();
    return () => {
      loop.stop();
      pulse.setValue(0);
    };
  }, [reduce, pulse]);
  // The box leaves room for the ring. Negative margins keep the dot itself
  // flush with the text around it.
  const box = {
    width: size * 2,
    height: size * 2,
    marginHorizontal: -size / 2,
  };
  const dot = { width: size, height: size, borderRadius: size / 2 };
  return (
    <View
      style={[styles.dotBox, box]}
      // Decoration: the text beside it already says "Training now".
      importantForAccessibility="no"
      accessibilityElementsHidden
    >
      {!reduce && (
        <Animated.View
          style={[
            styles.dotRing,
            dot,
            {
              opacity: pulse.interpolate({
                inputRange: [0, 1],
                outputRange: [0.5, 0],
              }),
              transform: [
                {
                  scale: pulse.interpolate({
                    inputRange: [0, 1],
                    outputRange: [1, 2],
                  }),
                },
              ],
            },
          ]}
        />
      )}
      <View style={[styles.dot, dot]} />
    </View>
  );
}

/**
 * Fades a row in when it arrives while the screen is open, like a friend's
 * new set. `animate` counts only on mount: the row starts hidden, then fades
 * in once the system says motion is fine, or shows at once if it isn't.
 */
export function FadeIn({
  animate,
  children,
}: {
  animate: boolean;
  children: ReactNode;
}) {
  const reduce = useReduceMotion();
  const fade = useRef(animate && reduce !== true).current;
  const opacity = useRef(new Animated.Value(fade ? 0 : 1)).current;
  useEffect(() => {
    if (!fade || reduce === null) return;
    if (reduce) return opacity.setValue(1);
    const anim = Animated.timing(opacity, {
      toValue: 1,
      duration: 120,
      useNativeDriver: true,
    });
    anim.start();
    return () => anim.stop();
  }, [fade, reduce, opacity]);
  return <Animated.View style={{ opacity }}>{children}</Animated.View>;
}

/** A block of related lines with a divider under it (UI v1 has no cards). Tappable when given `onPress`. */
export function Card({
  children,
  onPress,
  accessibilityLabel,
  accessibilityHint,
}: {
  children: ReactNode;
  onPress?: () => void;
  accessibilityLabel?: string;
  accessibilityHint?: string;
}) {
  const styles = useStyles();
  if (!onPress) return <View style={styles.card}>{children}</View>;
  return (
    <Pressable
      feedback="dim"
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityHint={accessibilityHint}
      style={styles.card}
    >
      {children}
    </Pressable>
  );
}

export function SectionTitle({ title }: { title: string }) {
  const styles = useStyles();
  return (
    <Text role="heading" style={styles.section} accessibilityRole="header">
      {title}
    </Text>
  );
}

/** A 40 tall control that opens the six emoji. Filled in `ink` once you've reacted. */
function EmojiChip({
  on,
  ...props
}: {
  on: boolean;
  open: boolean;
  onPress: () => void;
  label: string;
  hint?: string | undefined;
  children: ReactNode;
}) {
  const styles = useStyles();
  return (
    <Pressable
      haptic="tap"
      onPress={props.onPress}
      hitSlop={6}
      accessibilityRole="button"
      accessibilityState={{ selected: on, expanded: props.open }}
      accessibilityLabel={props.label}
      accessibilityHint={props.hint}
      style={[styles.chip, on && styles.chipOn]}
    >
      {props.children}
    </Pressable>
  );
}

/**
 * The reactions on a friend's set as one chip: a smiley, or the emoji used and
 * how many people reacted. The caller shows `ReactionPicker` under the row
 * while `open`.
 */
export function ReactionChip({
  summary,
  open,
  onPress,
  label,
}: {
  summary: ReactionSummary;
  open: boolean;
  onPress: () => void;
  /** What the set was, like "Bench press 65 kg × 5 PR". */
  label: string;
}) {
  const styles = useStyles();
  const on = summary.mine !== null;
  return (
    <EmojiChip
      on={on}
      open={open}
      onPress={onPress}
      label={on ? `Change your reaction to ${label}` : `React to ${label}`}
      hint={reactedLabel(summary.groups) || undefined}
    >
      {summary.count === 0 ? (
        <Icon name="mood" size="small" />
      ) : (
        <>
          <Text style={styles.chipEmoji}>
            {summary.groups
              .slice(0, 3)
              .map((g) => g.emoji)
              .join("")}
          </Text>
          <Text style={[styles.chipText, on && styles.chipOnText]}>
            {summary.count}
          </Text>
        </>
      )}
    </EmojiChip>
  );
}

/** The six emoji, with yours marked, and who picked what. Tapping yours takes it back. */
export function ReactionPicker({
  summary,
  onPick,
}: {
  summary: ReactionSummary;
  onPick: (emoji: ReactionEmoji) => void;
}) {
  const styles = useStyles();
  return (
    <View style={styles.picker}>
      <View style={styles.pickerRow}>
        {REACTION_EMOJI.map((emoji) => {
          const on = emoji === summary.mine;
          return (
            <Pressable
              key={emoji}
              onPress={() => onPick(emoji)}
              accessibilityRole="button"
              accessibilityState={{ selected: on }}
              accessibilityLabel={
                on ? `Take back ${emoji}` : `React with ${emoji}`
              }
              style={[styles.pickerEmoji, on && styles.pickerEmojiOn]}
            >
              <Text style={styles.pickerText}>{emoji}</Text>
            </Pressable>
          );
        })}
      </View>
      {summary.count > 0 && (
        <Text role="small" style={styles.pickerNames}>
          {summary.groups
            .map((g) => `${g.emoji} ${g.names.join(", ")}`)
            .join("   ")}
        </Text>
      )}
    </View>
  );
}

/** The reactions on a friend's whole workout: a chip per emoji, then React until you have. */
export function WorkoutReactions({
  summary,
  onReact,
}: {
  summary: ReactionSummary;
  onReact: (emoji: ReactionEmoji) => void;
}) {
  const styles = useStyles();
  const [open, setOpen] = useState(false);
  const toggle = () => setOpen((o) => !o);
  return (
    <View>
      <View style={styles.reactions}>
        {summary.groups.map((g) => {
          const on = g.emoji === summary.mine;
          return (
            <EmojiChip
              key={g.emoji}
              on={on}
              open={open}
              onPress={toggle}
              label={reactedLabel([g])}
              hint={on ? "Changes your reaction" : "Shows the reactions"}
            >
              <Text style={styles.chipEmoji}>{g.emoji}</Text>
              <Text style={[styles.chipText, on && styles.chipOnText]}>
                {g.names.length}
              </Text>
            </EmojiChip>
          );
        })}
        {summary.mine === null && (
          <EmojiChip
            on={false}
            open={open}
            onPress={toggle}
            label="React to this workout"
          >
            <Icon name="mood" size="small" />
            <Text style={styles.chipText}>React</Text>
          </EmojiChip>
        )}
      </View>
      {open && (
        <ReactionPicker
          summary={summary}
          onPick={(emoji) => {
            setOpen(false);
            onReact(emoji);
          }}
        />
      )}
    </View>
  );
}

/** A friend's initial in a radius 8 square, or yours in the accent colour. */
export function Avatar({
  name,
  size = 40,
  highlight = false,
}: {
  name: string;
  size?: number;
  /** The signed-in user, in the primary colour. */
  highlight?: boolean;
}) {
  const styles = useStyles();
  const large = useLargeText();
  const initial = [...name.trim()][0]?.toUpperCase() ?? "?";
  return (
    <View
      style={[
        styles.avatar,
        highlight && styles.avatarSelf,
        { width: size, height: size },
      ]}
      importantForAccessibility="no"
      accessibilityElementsHidden
    >
      <Text
        style={[
          styles.avatarText,
          highlight && styles.avatarSelfText,
          { fontSize: size * 0.42 },
          // Body text's line is taller than a big letter's square.
          large && { lineHeight: size * 0.5 },
        ]}
      >
        {initial}
      </Text>
    </View>
  );
}

/** A small `raised` label, like "Superset". `ink` fills it. */
export function Tag({
  label,
  tone = "plain",
}: {
  label: string;
  tone?: "plain" | "ink";
}) {
  const styles = useStyles();
  return (
    <View style={[styles.tag, tone === "ink" && styles.tagInk]}>
      <Text
        style={[styles.tagText, tone === "ink" && styles.tagInkText]}
        numberOfLines={1}
      >
        {label}
      </Text>
    </View>
  );
}

/** Muscle names as one Small line, "Chest, Triceps" (UI v1 has no tags for these). */
export function TagRow({ labels }: { labels: readonly string[] }) {
  if (labels.length === 0) return null;
  return <Text role="small">{labels.join(", ")}</Text>;
}

/** A row of big numbers with small labels under them, like "5,230 kg / Volume". */
export function StatRow({
  stats,
}: {
  stats: readonly { label: string; value: string | null }[];
}) {
  const styles = useStyles();
  const large = useLargeText();
  const shown = stats.filter(
    (s): s is { label: string; value: string } => s.value !== null,
  );
  if (shown.length === 0) return null;
  return (
    <View style={[styles.statRow, large && styles.statRowLarge]}>
      {shown.map((s) => (
        <View
          key={s.label}
          style={!large && styles.stat}
          accessible
          accessibilityLabel={`${s.label}: ${s.value}`}
        >
          <Text role="date" numberOfLines={1} adjustsFontSizeToFit>
            {spaceUnit(s.value)}
          </Text>
          <Text role="small" numberOfLines={large ? undefined : 1}>
            {s.label}
          </Text>
        </View>
      ))}
    </View>
  );
}

/** Workout or exercise notes, quieter than the numbers around them. */
export function Note({
  text,
  numberOfLines,
}: {
  text: string;
  numberOfLines?: number;
}) {
  return (
    <Text role="small" numberOfLines={numberOfLines}>
      {text}
    </Text>
  );
}

/** One choice out of a few, as a row of chips that fill the width. Selected is filled in `ink`. */
export function Segmented<T extends string>({
  options,
  value,
  onChange,
  label,
}: {
  options: readonly { value: T; label: string; icon?: IconName }[];
  value: T;
  onChange: (value: T) => void;
  /** What the choice is, for screen readers: "Time range". */
  label: string;
}) {
  const styles = useStyles();
  const large = useLargeText();
  return (
    <View
      style={[styles.segmented, large && styles.segmentedLarge]}
      accessibilityLabel={label}
    >
      {options.map((o) => {
        const on = o.value === value;
        return (
          <Pressable
            haptic="tick"
            key={o.value}
            onPress={() => onChange(o.value)}
            accessibilityRole="tab"
            accessibilityState={{ selected: on }}
            accessibilityLabel={o.label}
            style={[
              styles.segment,
              large ? styles.segmentLarge : styles.segmentEven,
              on && styles.segmentOn,
            ]}
          >
            {o.icon && (
              <Icon
                name={o.icon}
                size="small"
                color={on ? "onPrimary" : "text"}
              />
            )}
            <Text
              style={[styles.segmentText, on && styles.segmentOnText]}
              numberOfLines={large ? undefined : 1}
              adjustsFontSizeToFit={!large}
            >
              {o.label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

/** A full-width tappable row between dividers, with a chevron. */
export function LinkRow({
  title,
  subtitle,
  onPress,
  accessibilityHint,
}: {
  title: string;
  subtitle?: string | null;
  onPress: () => void;
  accessibilityHint?: string;
}) {
  const styles = useStyles();
  const large = useLargeText();
  return (
    <Pressable
      feedback="dim"
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={subtitle ? `${title}. ${subtitle}` : title}
      accessibilityHint={accessibilityHint}
      style={styles.linkRow}
    >
      <View style={styles.linkBody}>
        <Text style={styles.linkTitle}>{title}</Text>
        {subtitle ? (
          <Text role="small" numberOfLines={large ? undefined : 1}>
            {subtitle}
          </Text>
        ) : null}
      </View>
      <Icon name="chevron_right" color="muted" />
    </Pressable>
  );
}

const useStyles = themedStyles((c, dark) => ({
  avatar: {
    borderRadius: 8,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: c.secondary,
  },
  avatarSelf: { backgroundColor: c.accent },
  avatarText: { fontWeight: "600" },
  avatarSelfText: { color: c.onAccent },
  tag: {
    borderRadius: 8,
    paddingHorizontal: 8,
    paddingVertical: 2,
    backgroundColor: c.secondary,
    flexShrink: 1,
  },
  tagInk: { backgroundColor: c.primary },
  tagText: { fontSize: 13, fontWeight: "600" },
  tagInkText: { color: c.onPrimary },
  statRow: { flexDirection: "row", gap: 16 },
  // Each as wide as its own words, on the next line when the row is full.
  statRowLarge: { flexWrap: "wrap", columnGap: 24, rowGap: 8 },
  stat: { flex: 1, gap: 0 },
  segmented: { flexDirection: "row", gap: 8 },
  segmentEven: { flex: 1 },
  segment: {
    flexDirection: "row",
    gap: 6,
    minHeight: 40,
    borderRadius: 8,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 6,
    // Unselected follows the secondary button: outlined in light, filled in dark.
    borderWidth: 1.5,
    borderColor: dark ? c.secondary : c.text,
    backgroundColor: dark ? c.secondary : undefined,
  },
  // As wide as its label or wider, on the next line when the row is full.
  segmentedLarge: { flexWrap: "wrap" },
  segmentLarge: { flexGrow: 1, paddingHorizontal: 12 },
  segmentOn: { backgroundColor: c.primary, borderColor: c.primary },
  segmentText: { flexShrink: 1, fontSize: 14, fontWeight: "600" },
  segmentOnText: { color: c.onPrimary },
  linkRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    minHeight: 56,
    paddingVertical: 12,
    borderTopWidth: 1,
    borderBottomWidth: 1,
    borderColor: c.line,
  },
  linkBody: { flex: 1, gap: 2 },
  linkTitle: { fontWeight: "600" },
  dotBox: { alignItems: "center", justifyContent: "center" },
  dot: { backgroundColor: c.accent },
  dotRing: { position: "absolute", backgroundColor: c.accent },
  card: {
    paddingTop: 4,
    paddingBottom: 16,
    gap: 8,
    borderBottomWidth: 1,
    borderColor: c.line,
  },
  section: { marginTop: 12 },
  chip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    minHeight: 40,
    minWidth: 44,
    paddingHorizontal: 12,
    borderRadius: 8,
    borderWidth: 1.5,
    borderColor: dark ? c.secondary : c.text,
    backgroundColor: dark ? c.secondary : undefined,
    justifyContent: "center",
  },
  chipOn: { backgroundColor: c.primary, borderColor: c.primary },
  chipText: { fontSize: 14, fontWeight: "600" },
  chipOnText: { color: c.onPrimary },
  chipEmoji: { fontSize: 18, lineHeight: 24 },
  reactions: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  picker: {
    marginTop: 8,
    padding: 4,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: c.line,
    backgroundColor: c.surface,
  },
  pickerRow: { flexDirection: "row" },
  pickerEmoji: {
    flex: 1,
    height: 48,
    borderRadius: 8,
    alignItems: "center",
    justifyContent: "center",
  },
  pickerEmojiOn: { backgroundColor: c.secondary },
  pickerText: { fontSize: 26, lineHeight: 34 },
  pickerNames: { paddingHorizontal: 8, paddingTop: 4, paddingBottom: 6 },
}));
