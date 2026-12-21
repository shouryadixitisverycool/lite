import { type ReactNode, useEffect, useRef, useState } from "react";
import { AccessibilityInfo, Animated, Pressable, View } from "react-native";
import { Text, themedStyles } from "@/ui/theme";
import { namesLabel, type ReactionSummary } from "./logic";

export { Button } from "@/ui/button";

// The last answer from the system, so rows that mount later know it at once.
let lastReduceMotion: boolean | null = null;

/**
 * Whether the system asks for less motion: null until it answers. Starts from
 * the last known answer, then asks again and follows changes.
 */
export function useReduceMotion(): boolean | null {
  const [reduce, setReduce] = useState(lastReduceMotion);
  useEffect(() => {
    let live = true;
    const update = (r: boolean) => {
      lastReduceMotion = r;
      if (live) setReduce(r);
    };
    AccessibilityInfo.isReduceMotionEnabled().then(update, () => update(true));
    const sub = AccessibilityInfo.addEventListener(
      "reduceMotionChanged",
      update,
    );
    return () => {
      live = false;
      sub.remove();
    };
  }, []);
  return reduce;
}

/** The green "training now" dot. A soft ring pulses around it unless reduce motion is on. */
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
      duration: 250,
      useNativeDriver: true,
    });
    anim.start();
    return () => anim.stop();
  }, [fade, reduce, opacity]);
  return <Animated.View style={{ opacity }}>{children}</Animated.View>;
}

/** A rounded card that lifts off the screen background. Tappable when given `onPress`. */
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
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityHint={accessibilityHint}
      style={({ pressed }) => [styles.card, pressed && styles.pressed]}
    >
      {children}
    </Pressable>
  );
}

export function SectionTitle({ title }: { title: string }) {
  const styles = useStyles();
  return (
    <Text style={styles.section} accessibilityRole="header">
      {title}
    </Text>
  );
}

/**
 * One-tap reaction on a friend's PR set. Shows the count, and fills in when
 * you've reacted. The label says who reacted, for screen readers.
 */
export function ReactionChip({
  summary,
  onPress,
  label,
}: {
  summary: ReactionSummary;
  onPress: () => void;
  /** What the PR was, like "Bench press 65 kg × 5". */
  label: string;
}) {
  const styles = useStyles();
  const who = namesLabel(summary.names);
  return (
    <Pressable
      onPress={onPress}
      hitSlop={6}
      accessibilityRole="button"
      accessibilityState={{ selected: summary.reactedByMe }}
      accessibilityLabel={
        summary.reactedByMe
          ? `Remove your reaction to ${label}`
          : `React to ${label}`
      }
      accessibilityHint={who ? `Reacted: ${who}` : undefined}
      style={({ pressed }) => [
        styles.chip,
        summary.reactedByMe && styles.chipOn,
        pressed && styles.pressed,
      ]}
    >
      <Text style={styles.chipIcon}>👏</Text>
      {summary.count > 0 && (
        <Text
          style={[styles.chipCount, summary.reactedByMe && styles.chipOnText]}
        >
          {summary.count}
        </Text>
      )}
    </Pressable>
  );
}

export function PrBadge({ children }: { children: string }) {
  const styles = useStyles();
  return (
    <View style={styles.badge}>
      <Text style={styles.badgeText}>{children}</Text>
    </View>
  );
}

/** A round initial for a friend, or for you in the primary colour. */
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
  const initial = [...name.trim()][0]?.toUpperCase() ?? "?";
  return (
    <View
      style={[
        styles.avatar,
        highlight && styles.avatarSelf,
        { width: size, height: size, borderRadius: size / 2 },
      ]}
      importantForAccessibility="no"
      accessibilityElementsHidden
    >
      <Text
        style={[
          styles.avatarText,
          highlight && styles.avatarSelfText,
          { fontSize: size * 0.42 },
        ]}
      >
        {initial}
      </Text>
    </View>
  );
}

/** A small tonal pill, like a muscle name or "Superset". */
export function Tag({
  label,
  tone = "plain",
}: {
  label: string;
  tone?: "plain" | "accent" | "pr";
}) {
  const styles = useStyles();
  return (
    <View
      style={[
        styles.tag,
        tone === "accent" && styles.tagAccent,
        tone === "pr" && styles.tagPr,
      ]}
    >
      <Text
        style={[styles.tagText, tone === "accent" && styles.tagAccentText]}
        numberOfLines={1}
      >
        {label}
      </Text>
    </View>
  );
}

export function TagRow({ labels }: { labels: readonly string[] }) {
  const styles = useStyles();
  if (labels.length === 0) return null;
  return (
    <View style={styles.tagRow}>
      {labels.map((l) => (
        <Tag key={l} label={l} />
      ))}
    </View>
  );
}

/** A row of big numbers with small labels under them, like "5,230 kg / Volume". */
export function StatRow({
  stats,
}: {
  stats: readonly { label: string; value: string | null }[];
}) {
  const styles = useStyles();
  const shown = stats.filter(
    (s): s is { label: string; value: string } => s.value !== null,
  );
  if (shown.length === 0) return null;
  return (
    <View style={styles.statRow}>
      {shown.map((s) => (
        <View
          key={s.label}
          style={styles.stat}
          accessible
          accessibilityLabel={`${s.label}: ${s.value}`}
        >
          <Text style={styles.statValue} numberOfLines={1} adjustsFontSizeToFit>
            {s.value}
          </Text>
          <Text style={styles.statLabel} numberOfLines={1}>
            {s.label}
          </Text>
        </View>
      ))}
    </View>
  );
}

/** Workout or exercise notes, set off from the numbers around them. */
export function Note({
  text,
  numberOfLines,
}: {
  text: string;
  numberOfLines?: number;
}) {
  const styles = useStyles();
  return (
    <View style={styles.note}>
      <Text style={styles.noteText} numberOfLines={numberOfLines}>
        {text}
      </Text>
    </View>
  );
}

/** One choice out of a few, as a row of chips that fill the width. */
export function Segmented<T extends string>({
  options,
  value,
  onChange,
  label,
}: {
  options: readonly { value: T; label: string }[];
  value: T;
  onChange: (value: T) => void;
  /** What the choice is, for screen readers: "Time range". */
  label: string;
}) {
  const styles = useStyles();
  return (
    <View style={styles.segmented} accessibilityLabel={label}>
      {options.map((o) => {
        const on = o.value === value;
        return (
          <Pressable
            key={o.value}
            onPress={() => onChange(o.value)}
            accessibilityRole="tab"
            accessibilityState={{ selected: on }}
            accessibilityLabel={o.label}
            style={({ pressed }) => [
              styles.segment,
              on && styles.segmentOn,
              pressed && styles.pressed,
            ]}
          >
            <Text
              style={[styles.segmentText, on && styles.segmentOnText]}
              numberOfLines={1}
            >
              {o.label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

/** A full-width tappable row inside a card, with a chevron: "Leaderboards ›". */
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
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={subtitle ? `${title}. ${subtitle}` : title}
      accessibilityHint={accessibilityHint}
      style={({ pressed }) => [styles.linkRow, pressed && styles.pressed]}
    >
      <View style={styles.linkBody}>
        <Text style={styles.linkTitle}>{title}</Text>
        {subtitle ? (
          <Text style={styles.linkSubtitle} numberOfLines={1}>
            {subtitle}
          </Text>
        ) : null}
      </View>
      <Text style={styles.chevron}>›</Text>
    </Pressable>
  );
}

const useStyles = themedStyles((c) => ({
  avatar: {
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: c.secondary,
  },
  avatarSelf: { backgroundColor: c.primary },
  avatarText: { fontWeight: "700" },
  avatarSelfText: { color: c.onPrimary },
  tag: {
    borderRadius: 8,
    paddingHorizontal: 8,
    paddingVertical: 3,
    backgroundColor: c.secondary,
    flexShrink: 1,
  },
  tagAccent: { backgroundColor: c.primary },
  tagPr: { backgroundColor: c.secondary },
  tagText: { fontSize: 12, fontWeight: "600" },
  tagAccentText: { color: c.onPrimary },
  tagRow: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
  statRow: { flexDirection: "row", gap: 8 },
  stat: {
    flex: 1,
    borderRadius: 12,
    paddingVertical: 10,
    paddingHorizontal: 8,
    backgroundColor: c.background,
    alignItems: "center",
    gap: 2,
  },
  statValue: {
    fontSize: 17,
    fontWeight: "700",
    fontVariant: ["tabular-nums"],
  },
  statLabel: { fontSize: 12, color: c.muted },
  note: {
    borderLeftWidth: 3,
    borderLeftColor: c.secondary,
    paddingLeft: 10,
    paddingVertical: 2,
  },
  noteText: { fontSize: 14, fontStyle: "italic", color: c.muted },
  segmented: {
    flexDirection: "row",
    borderRadius: 20,
    padding: 3,
    gap: 3,
    backgroundColor: c.surface,
  },
  segment: {
    flex: 1,
    minHeight: 40,
    borderRadius: 17,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 6,
  },
  segmentOn: { backgroundColor: c.primary },
  segmentText: { fontSize: 14, fontWeight: "600", color: c.muted },
  segmentOnText: { color: c.onPrimary },
  linkRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    minHeight: 48,
    borderRadius: 16,
    paddingHorizontal: 16,
    paddingVertical: 12,
    backgroundColor: c.surface,
  },
  linkBody: { flex: 1, gap: 2 },
  linkTitle: { fontSize: 16, fontWeight: "600" },
  linkSubtitle: { fontSize: 14, color: c.muted },
  chevron: { fontSize: 24, color: c.muted, marginTop: -2 },
  dotBox: { alignItems: "center", justifyContent: "center" },
  dot: { backgroundColor: c.text },
  dotRing: { position: "absolute", backgroundColor: c.text },
  card: {
    borderRadius: 16,
    padding: 16,
    gap: 8,
    backgroundColor: c.surface,
  },
  pressed: { opacity: 0.7 },
  section: {
    fontSize: 13,
    fontWeight: "600",
    letterSpacing: 0.6,
    textTransform: "uppercase",
    color: c.muted,
    marginTop: 8,
    marginHorizontal: 4,
  },
  chip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    minHeight: 32,
    // Wide enough for the icon and a count, so reacting doesn't shift the row.
    minWidth: 64,
    paddingHorizontal: 10,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: c.secondary,
    justifyContent: "center",
  },
  chipOn: { backgroundColor: c.primary, borderColor: c.primary },
  chipIcon: { fontSize: 15 },
  chipCount: { fontSize: 14, fontWeight: "600", fontVariant: ["tabular-nums"] },
  chipOnText: { color: c.onPrimary },
  badge: {
    borderRadius: 6,
    paddingHorizontal: 6,
    paddingVertical: 1,
    backgroundColor: c.secondary,
  },
  badgeText: { fontSize: 12, fontWeight: "700" },
}));
