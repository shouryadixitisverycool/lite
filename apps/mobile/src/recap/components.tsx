// What the recap pages share.
import type { Recap, RecapPeriod, WeightUnit } from "@lite/core";
import { type ReactNode, useEffect, useLayoutEffect, useRef } from "react";
import {
  Animated,
  type StyleProp,
  useWindowDimensions,
  View,
  type ViewStyle,
} from "react-native";
import { MONTHS_SHORT, spaceUnit } from "@/history/logic";
import { usePan } from "@/iron/use-pan";
import { nameSize } from "@/routines/page";
import { Haptic } from "@/ui/haptic";
import { IconButton } from "@/ui/icon-button";
import { useReduceMotion } from "@/ui/reduce-motion";
import { Text, themedStyles } from "@/ui/theme";
import { monthWeeks, periodName, recapTitle, totalsOf } from "./logic";
import type { RecapData } from "./use-recaps";

/** The header's two arrows: the period before and the one after. */
export function PeriodArrows({
  period,
  canGoBack,
  canGoForward,
  onStep,
}: {
  period: RecapPeriod;
  canGoBack: boolean;
  canGoForward: boolean;
  onStep: (by: 1 | -1) => void;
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
        onPress={() => onStep(-1)}
      />
      <IconButton
        small
        color="text"
        icon="chevron_right"
        label={`Next ${period.kind}`}
        disabled={!canGoForward}
        onPress={() => onStep(1)}
      />
    </View>
  );
}

/** A name or a number, as wide as its box. */
export function Huge({
  children,
  like = children,
  width,
  most = 112,
  height = 130,
}: {
  children: string;
  /** As big as this would be, so a shorter one in its place moves nothing. */
  like?: string;
  width: number;
  most?: number;
  height?: number;
}) {
  const size = nameSize(like, { width, height }, [30, most]);
  return (
    <Text
      role="readout"
      // Fitted to the width, so the phone's text size can't make it bigger.
      allowFontScaling={false}
      style={{ fontSize: size, lineHeight: size * 1.1, letterSpacing: -0.5 }}
    >
      {children}
    </Text>
  );
}

/** The month or year, and how far it is while it lasts. */
export function PeriodName({
  data: { recap, nowMs },
  width,
  month,
}: {
  data: RecapData;
  width: number;
  /** The month picked in a year, which takes the line under it. */
  month?: string | undefined;
}) {
  const styles = useStyles();
  const { period, status } = recap;
  const [name = "", year] = periodName(period, nowMs).split(" ");
  const day = new Date(nowMs);
  const soFar =
    status === "partial"
      ? `So far, to ${day.getDate()} ${MONTHS_SHORT[day.getMonth()]}`
      : null;
  const line = month ?? year ?? soFar;
  return (
    <View
      accessible
      accessibilityRole="header"
      accessibilityLabel={month ? `${month} ${name}` : recapTitle(recap, nowMs)}
    >
      <Huge width={width}>{name}</Huge>
      {/* A year keeps the line's room, so a pick moves nothing. */}
      {(line || period.kind === "year") && (
        <Text style={month ? styles.strong : styles.quiet}>{line ?? " "}</Text>
      )}
    </View>
  );
}

const FAR = 70;
const FAST = 0.4;
/** How long the next one may take before this one slides back, for a read that fails. */
const LATE = 1000;

/** A sideways swipe goes to the next month, year or person. */
export function Swipe({
  at,
  can,
  onStep,
  style,
  children,
}: {
  /** Changes once the new one is there. */
  at: string;
  can: (by: 1 | -1) => boolean;
  onStep: (by: 1 | -1) => void;
  style?: StyleProp<ViewStyle>;
  children: ReactNode;
}) {
  const { width } = useWindowDimensions();
  const still = useReduceMotion() !== false;
  const slide = useRef(new Animated.Value(0)).current;
  const way = useRef(0);
  const late = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(late.current), []);
  const home = () => {
    if (still) return slide.setValue(0);
    Animated.spring(slide, {
      toValue: 0,
      stiffness: 260,
      damping: 28,
      mass: 1,
      useNativeDriver: true,
    }).start();
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs as the next one arrives
  useLayoutEffect(() => {
    clearTimeout(late.current);
    if (way.current === 0) return;
    slide.setValue(still ? 0 : way.current * width * 0.5);
    way.current = 0;
    home();
  }, [at]);
  const pan = usePan({
    origin: useRef({ x: 0, y: 0 }),
    axis: "x",
    // A new drag has the page now, so the old one doesn't pull it back.
    onStart: () => {
      clearTimeout(late.current);
      way.current = 0;
    },
    onMove: ({ dx }) => slide.setValue(can(dx < 0 ? 1 : -1) ? dx : dx * 0.25),
    onEnd: ({ dx, vx, lead }, cancelled) => {
      const gone = dx + lead;
      const flicked = Math.abs(vx) >= FAST;
      const by = (flicked ? vx : gone) < 0 ? 1 : -1;
      const goes =
        !cancelled &&
        (flicked ? vx * gone > 0 : Math.abs(gone) >= FAR) &&
        can(by);
      if (!goes) return home();
      Haptic.tick();
      way.current = by;
      clearTimeout(late.current);
      late.current = setTimeout(() => {
        way.current = 0;
        home();
      }, LATE);
      onStep(by);
    },
  });
  return (
    <View {...pan} style={style}>
      <Animated.View style={{ transform: [{ translateX: slide }] }}>
        {children}
      </Animated.View>
    </View>
  );
}

/** Time, weight and records, each as wide as it needs. */
export function Totals({
  of,
  like,
  unit,
}: {
  of: { totals: Recap["totals"] };
  /** What `of` was picked from. The row stays while this one has something in it. */
  like: { totals: Recap["totals"] };
  unit: WeightUnit;
}) {
  const styles = useStyles();
  const all = totalsOf(of, unit);
  if (all.length === 0 && totalsOf(like, unit).length === 0) return null;
  return (
    <View style={styles.totals}>
      {all.length === 0 && (
        <View
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
        >
          <Text role="date"> </Text>
          <Text role="small"> </Text>
        </View>
      )}
      {all.map((t) => (
        <View
          key={t.label}
          accessible
          accessibilityLabel={`${t.value} ${t.label}`}
        >
          <Text role="date">{spaceUnit(t.value)}</Text>
          <Text role="small">{t.label}</Text>
        </View>
      ))}
    </View>
  );
}

const LETTERS = ["M", "T", "W", "T", "F", "S", "S"];

/** The days of the month. A day you trained is a full circle, and the rest are only numbers. */
export function Days({
  year,
  month,
  trainedDays,
  today,
}: {
  year: number;
  month: number;
  trainedDays: readonly string[];
  /** The day it is, in the month that lasts. */
  today: number | null;
}) {
  const styles = useStyles();
  const { width, fontScale } = useWindowDimensions();
  const size = Math.min(38 * Math.min(1.4, fontScale), (width - 32) / 7 - 2);
  const weeks = monthWeeks(year, month, trainedDays);
  const trained = weeks.flat().flatMap((d) => (d?.trained ? [d.day] : []));
  return (
    <View
      accessible
      accessibilityLabel={
        trained.length === 0
          ? "No days trained"
          : `Trained on ${trained.length} ${trained.length === 1 ? "day" : "days"}: ${trained.join(", ")}`
      }
    >
      <View style={styles.week}>
        {LETTERS.map((l, i) => (
          <Text
            // biome-ignore lint/suspicious/noArrayIndexKey: weekdays are positional
            key={i}
            role="minimum"
            maxFontSizeMultiplier={1.4}
            style={styles.letter}
          >
            {l}
          </Text>
        ))}
      </View>
      {weeks.map((week, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: weeks are positional
        <View key={i} style={styles.week}>
          {week.map((d, j) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: days are positional
            <View key={j} style={styles.cell}>
              <View
                // So a day that fills in later keeps its radius on Android (see AppTabBar).
                collapsable={false}
                style={[
                  { width: size, height: size, borderRadius: size / 2 },
                  styles.day,
                  d?.trained && styles.trained,
                ]}
              >
                {d && (
                  <Text
                    role="small"
                    maxFontSizeMultiplier={1.4}
                    style={[
                      d.trained && styles.onTrained,
                      !d.trained &&
                        today !== null &&
                        d.day > today &&
                        styles.later,
                    ]}
                  >
                    {d.day}
                  </Text>
                )}
              </View>
            </View>
          ))}
        </View>
      ))}
    </View>
  );
}

const useStyles = themedStyles((c) => ({
  arrows: { flexDirection: "row", gap: 12 },
  quiet: { color: c.muted },
  strong: { fontWeight: "600" },
  totals: {
    flexDirection: "row",
    flexWrap: "wrap",
    columnGap: 28,
    rowGap: 12,
    paddingHorizontal: 16,
  },
  week: { flexDirection: "row" },
  letter: { flex: 1, textAlign: "center" },
  cell: { flex: 1, alignItems: "center", paddingVertical: 1 },
  day: { alignItems: "center", justifyContent: "center" },
  trained: { backgroundColor: c.accent },
  onTrained: { color: c.onAccent, fontWeight: "600" },
  later: { color: c.faint },
}));
