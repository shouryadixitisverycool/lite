import type { ReactNode } from "react";
import { Pressable, View } from "react-native";
import { Text, themedStyles, useColors } from "@/ui/theme";
import type { SyncTone } from "./logic";

/** A titled group of rows on one card, like the system settings app. */
export function Section({
  title,
  footer,
  children,
}: {
  title: string;
  /** Muted text under the card. */
  footer?: string | null;
  children: ReactNode;
}) {
  const styles = useStyles();
  return (
    <View style={styles.section}>
      <Text style={styles.sectionTitle} accessibilityRole="header">
        {title}
      </Text>
      <View style={styles.card}>{children}</View>
      {footer ? <Text style={styles.footer}>{footer}</Text> : null}
    </View>
  );
}

/** Space inside a section card for anything that isn't a plain row. */
export function Block({ children }: { children: ReactNode }) {
  const styles = useStyles();
  return <View style={styles.block}>{children}</View>;
}

/** A hairline between rows of one card. */
export function Divider() {
  const styles = useStyles();
  return <View style={styles.divider} />;
}

/** A row with a title, optional subtitle, and something on the right. Tappable with `onPress`. */
export function Row({
  title,
  subtitle,
  right,
  onPress,
  chevron = false,
  accessibilityLabel,
  accessibilityHint,
}: {
  title: string;
  subtitle?: string | null;
  right?: ReactNode;
  onPress?: () => void;
  chevron?: boolean;
  accessibilityLabel?: string;
  accessibilityHint?: string;
}) {
  const styles = useStyles();
  const body = (
    <>
      <View style={styles.rowBody}>
        <Text style={styles.rowTitle}>{title}</Text>
        {subtitle ? <Text style={styles.rowSubtitle}>{subtitle}</Text> : null}
      </View>
      {right}
      {chevron && <Text style={styles.chevron}>›</Text>}
    </>
  );
  if (!onPress) return <View style={styles.row}>{body}</View>;
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={
        accessibilityLabel ?? (subtitle ? `${title}. ${subtitle}` : title)
      }
      accessibilityHint={accessibilityHint}
      style={({ pressed }) => [styles.row, pressed && styles.pressed]}
    >
      {body}
    </Pressable>
  );
}

/** A small tinted note: an info line, or a warning. */
export function Note({
  text,
  tone = "info",
}: {
  text: string;
  tone?: "info" | "warn" | "error";
}) {
  const styles = useStyles();
  return (
    <View
      style={[
        styles.note,
        tone === "warn" && styles.noteWarn,
        tone === "error" && styles.noteError,
      ]}
    >
      <Text style={[styles.noteText, tone === "error" && styles.noteErrorText]}>
        {text}
      </Text>
    </View>
  );
}

/** An on/off switch in the theme's colours, the same on every platform. */
export function Toggle({
  value,
  onValueChange,
  accessibilityLabel,
}: {
  value: boolean;
  onValueChange: (value: boolean) => void;
  accessibilityLabel: string;
}) {
  const styles = useStyles();
  return (
    <Pressable
      onPress={() => onValueChange(!value)}
      hitSlop={8}
      accessibilityRole="switch"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ checked: value }}
      style={[styles.toggle, value && styles.toggleOn]}
    >
      <View style={[styles.thumb, value && styles.thumbOn]} />
    </Pressable>
  );
}

/** A coloured dot that says how sync is doing at a glance. */
export function StatusDot({ tone }: { tone: SyncTone }) {
  const c = useColors();
  const color =
    tone === "ok"
      ? c.text
      : tone === "error"
        ? c.error
        : tone === "busy"
          ? c.primary
          : c.muted;
  return (
    <View
      importantForAccessibility="no"
      accessibilityElementsHidden
      style={{ width: 10, height: 10, borderRadius: 5, backgroundColor: color }}
    />
  );
}

/** A thin bar filled to `fraction` (0 to 1). */
export function ProgressBar({
  fraction,
  label,
}: {
  fraction: number;
  label: string;
}) {
  const styles = useStyles();
  const pct = Math.round(Math.max(0, Math.min(1, fraction)) * 100);
  return (
    <View
      style={styles.track}
      accessible
      accessibilityRole="progressbar"
      accessibilityLabel={label}
      accessibilityValue={{ min: 0, max: 100, now: pct }}
    >
      <View style={[styles.fill, { width: `${pct}%` }]} />
    </View>
  );
}

/** A label above a big number, for the import counts. */
export function CountRow({
  label,
  value,
  hint,
  strong = false,
}: {
  label: string;
  value: number;
  hint?: string;
  strong?: boolean;
}) {
  const styles = useStyles();
  return (
    <View
      style={styles.countRow}
      accessible
      accessibilityLabel={`${label}: ${value}`}
      accessibilityHint={hint}
    >
      <View style={styles.rowBody}>
        <Text style={[styles.countLabel, strong && styles.countStrong]}>
          {label}
        </Text>
        {hint ? <Text style={styles.rowSubtitle}>{hint}</Text> : null}
      </View>
      <Text style={[styles.countValue, strong && styles.countStrong]}>
        {value.toLocaleString("en-US")}
      </Text>
    </View>
  );
}

const useStyles = themedStyles((c) => ({
  section: { gap: 8 },
  sectionTitle: {
    fontSize: 13,
    fontWeight: "600",
    letterSpacing: 0.6,
    textTransform: "uppercase",
    color: c.muted,
    paddingHorizontal: 4,
  },
  card: { borderRadius: 16, backgroundColor: c.surface, overflow: "hidden" },
  footer: { fontSize: 13, color: c.muted, paddingHorizontal: 4 },
  block: { padding: 16, gap: 12 },
  divider: {
    height: 1,
    marginLeft: 16,
    backgroundColor: c.secondary,
    opacity: 0.6,
  },
  row: {
    minHeight: 56,
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingHorizontal: 16,
    paddingVertical: 10,
  },
  pressed: { opacity: 0.6 },
  rowBody: { flex: 1, gap: 2 },
  rowTitle: { fontSize: 16, fontWeight: "500" },
  rowSubtitle: { fontSize: 13, color: c.muted },
  chevron: { fontSize: 22, color: c.muted, marginTop: -2 },
  note: {
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 10,
    backgroundColor: c.secondary,
  },
  noteWarn: { backgroundColor: c.secondary },
  noteError: { backgroundColor: c.secondary },
  noteText: { fontSize: 14, lineHeight: 20 },
  noteErrorText: { fontWeight: "500" },
  track: {
    height: 8,
    borderRadius: 4,
    backgroundColor: c.secondary,
    overflow: "hidden",
  },
  fill: { height: 8, borderRadius: 4, backgroundColor: c.primary },
  toggle: {
    width: 52,
    height: 32,
    borderRadius: 16,
    padding: 4,
    justifyContent: "center",
    backgroundColor: c.secondary,
    borderWidth: 2,
    borderColor: c.muted,
  },
  toggleOn: { backgroundColor: c.primary, borderColor: c.primary },
  thumb: {
    width: 16,
    height: 16,
    borderRadius: 8,
    marginLeft: 2,
    backgroundColor: c.muted,
  },
  thumbOn: {
    width: 24,
    height: 24,
    borderRadius: 12,
    marginLeft: 18,
    backgroundColor: c.onPrimary,
  },
  countRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingHorizontal: 16,
    paddingVertical: 12,
  },
  countLabel: { fontSize: 15 },
  countValue: {
    fontSize: 17,
    fontWeight: "600",
    fontVariant: ["tabular-nums"],
  },
  countStrong: { fontWeight: "700" },
}));
