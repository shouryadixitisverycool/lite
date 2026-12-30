import type { RecapPeriod } from "@lite/core";
import type { ReactNode } from "react";
import { View } from "react-native";
import { IconButton } from "@/ui/icon-button";
import { useLargeText } from "@/ui/large-text";
import { Pressable } from "@/ui/pressable";
import { Text, themedStyles } from "@/ui/theme";
import { daysPerMonth, type MonthDay, monthWeeks, shiftPeriod } from "./logic";

/** The header's two arrows: the period before and the one after. */
export function PeriodArrows({
  period,
  canGoBack,
  canGoForward,
  onChange,
}: {
  period: RecapPeriod;
  canGoBack: boolean;
  canGoForward: boolean;
  onChange: (period: RecapPeriod) => void;
}) {
  const styles = useStyles();
  return (
    <View style={styles.arrows}>
      <IconButton
        small
        color="text"
        icon="chevron_left"
        label={`Previous ${period.kind}`}
        disabled={!canGoBack}
        onPress={() => onChange(shiftPeriod(period, -1))}
      />
      <IconButton
        small
        color="text"
        icon="chevron_right"
        label={`Next ${period.kind}`}
        disabled={!canGoForward}
        onPress={() => onChange(shiftPeriod(period, 1))}
      />
    </View>
  );
}

/** A part of a recap, with a line above it unless it's the first. */
export function Block({
  title,
  first = false,
  children,
}: {
  title?: string;
  first?: boolean;
  children: ReactNode;
}) {
  const styles = useStyles();
  return (
    <View style={[styles.block, !first && styles.divider]}>
      {title && (
        <Text role="heading" accessibilityRole="header">
          {title}
        </Text>
      )}
      {children}
    </View>
  );
}

/** A name on the left and what it scored on the right. Long names wrap. */
export function FactRow({
  label,
  value,
  detail,
}: {
  label: string;
  value: string;
  detail?: string;
}) {
  const styles = useStyles();
  return (
    <View
      style={styles.fact}
      accessible
      accessibilityLabel={[`${label}: ${value}`, detail]
        .filter(Boolean)
        .join(", ")}
    >
      <Text style={styles.factLabel}>{label}</Text>
      <Text style={styles.factValue}>
        {value}
        {detail ? <Text role="small">{`  ${detail}`}</Text> : null}
      </Text>
    </View>
  );
}

/** One person's workouts, with a bar against whoever did the most. Yours is accent and a friend's is grey, as in Compare. */
export function PersonBar({
  name,
  self,
  count,
  max,
}: {
  name: string;
  self: boolean;
  count: number;
  max: number;
}) {
  const styles = useStyles();
  const large = useLargeText();
  return (
    <View
      accessible
      accessibilityLabel={`${name}: ${count} ${count === 1 ? "workout" : "workouts"}`}
    >
      <View style={styles.person}>
        <Text
          style={[styles.flex, styles.strong]}
          numberOfLines={large ? undefined : 1}
        >
          {name}
        </Text>
        <Text role="date" style={styles.count}>
          {count}
        </Text>
      </View>
      <View style={styles.track}>
        <View
          testID="person-bar"
          style={[
            styles.fill,
            self ? styles.selfFill : styles.friendFill,
            { width: `${max > 0 ? (count / max) * 100 : 0}%` },
          ]}
        />
      </View>
    </View>
  );
}

const LETTERS = ["M", "T", "W", "T", "F", "S", "S"];

/** The month as a calendar, Monday first. Days you trained are accent. */
export function MonthCalendar({
  year,
  month,
  trainedDays,
}: {
  year: number;
  month: number;
  trainedDays: readonly string[];
}) {
  const styles = useStyles();
  const weeks = monthWeeks(year, month, trainedDays);
  const trained = weeks
    .flat()
    .filter((d): d is MonthDay => d?.trained === true)
    .map((d) => d.day);
  return (
    <View
      style={styles.grid}
      accessible
      accessibilityLabel={`Trained on ${trained.length} ${trained.length === 1 ? "day" : "days"}: ${trained.join(", ")}`}
    >
      <View style={styles.gridRow}>
        {LETTERS.map((l, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: weekdays are positional
          <Text key={i} role="minimum" style={styles.letter}>
            {l}
          </Text>
        ))}
      </View>
      {weeks.map((week, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: weeks are positional
        <View key={i} style={styles.gridRow}>
          {week.map((d, j) => (
            <View
              // biome-ignore lint/suspicious/noArrayIndexKey: days are positional
              key={j}
              // So a day that fills in later keeps its radius on Android (see AppTabBar).
              collapsable={false}
              style={[
                styles.day,
                d && styles.cell,
                d?.trained && styles.cellOn,
              ]}
            >
              {d && (
                <Text
                  role="minimum"
                  style={d.trained && [styles.strong, styles.onText]}
                >
                  {d.day}
                </Text>
              )}
            </View>
          ))}
        </View>
      ))}
    </View>
  );
}

/** The year as twelve months with their trained days. A month you trained in is accent and opens. */
export function YearMonths({
  trainedDays,
  names,
  onOpen,
}: {
  trainedDays: readonly string[];
  names: { short: readonly string[]; long: readonly string[] };
  onOpen: (month: number) => void;
}) {
  const styles = useStyles();
  const counts = daysPerMonth(trainedDays);
  return (
    <View style={styles.grid}>
      {[0, 4, 8].map((from) => (
        <View key={from} style={styles.gridRow}>
          {counts.slice(from, from + 4).map((count, i) => {
            const month = from + i;
            const on = count > 0;
            return (
              <Pressable
                key={names.short[month]}
                disabled={!on}
                onPress={() => onOpen(month + 1)}
                accessibilityRole="button"
                accessibilityState={{ disabled: !on }}
                accessibilityLabel={`${names.long[month]}, ${count} ${count === 1 ? "day" : "days"} trained`}
                style={[styles.month, styles.cell, on && styles.cellOn]}
              >
                <Text role="minimum" style={on && styles.onText}>
                  {names.short[month]}
                </Text>
                <Text
                  role="date"
                  style={[styles.count, on ? styles.onText : styles.none]}
                >
                  {count}
                </Text>
              </Pressable>
            );
          })}
        </View>
      ))}
    </View>
  );
}

// Every use of the accent on the recaps is here.
const useStyles = themedStyles((c) => ({
  flex: { flex: 1, minWidth: 0 },
  strong: { fontWeight: "600" },
  arrows: { flexDirection: "row", gap: 12 },
  block: { paddingHorizontal: 16, paddingVertical: 16, gap: 8 },
  divider: { borderTopWidth: 1, borderColor: c.line },
  fact: {
    flexDirection: "row",
    alignItems: "baseline",
    gap: 12,
    paddingVertical: 6,
  },
  // Both shrink from their full width, so a long name can't push the label out.
  factLabel: { flexGrow: 1, flexShrink: 1 },
  factValue: { flexShrink: 1, fontWeight: "600", textAlign: "right" },
  person: { flexDirection: "row", alignItems: "baseline", gap: 12 },
  count: { lineHeight: 32 },
  track: {
    height: 6,
    borderRadius: 3,
    marginTop: 4,
    overflow: "hidden",
    backgroundColor: c.secondary,
  },
  fill: { height: 6, borderRadius: 3 },
  selfFill: { backgroundColor: c.accent },
  friendFill: { backgroundColor: c.muted },
  grid: { gap: 6 },
  gridRow: { flexDirection: "row", gap: 6 },
  letter: { flex: 1, textAlign: "center" },
  day: {
    flex: 1,
    minHeight: 32,
    borderRadius: 8,
    alignItems: "center",
    justifyContent: "center",
  },
  month: {
    flex: 1,
    minHeight: 64,
    borderRadius: 8,
    alignItems: "center",
    justifyContent: "center",
  },
  cell: { backgroundColor: c.secondary },
  cellOn: { backgroundColor: c.accent },
  onText: { color: c.onAccent },
  none: { color: c.muted },
}));
