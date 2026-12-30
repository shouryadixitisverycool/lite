// The week on one line: a number for each day, a tick where you trained, a dot
// where something is planned, and a full circle for today.
import type { RoutineSummary } from "@lite/core";
import { Text as RNText, useWindowDimensions, View } from "react-native";
import type { WeekDay } from "@/history/logic";
import { blend, readable } from "@/ui/color-math";
import { glyphs, ICON_FONT } from "@/ui/icon-glyphs";
import { useTextScale } from "@/ui/large-text";
import { Pressable } from "@/ui/pressable";
import { Text, themedStyles } from "@/ui/theme";

/** Seven two-digit numbers still fit beside each other at this size on a narrow phone. */
const GROWS = 1.5;

/** What a screen reader says about a day. */
const labelOf = (d: WeekDay, planned: readonly string[]) =>
  [
    `${d.name} ${d.dayOfMonth}`,
    d.isToday && "today",
    d.trained && "trained",
    planned.length > 0 && `${planned.join(" and ")} planned`,
  ]
    .filter(Boolean)
    .join(", ");

export function WeekStrip({
  days,
  routines,
  onDay,
}: {
  days: readonly WeekDay[];
  routines: readonly RoutineSummary[];
  /** Opens what you did on a day. */
  onDay: (day: WeekDay) => void;
}) {
  const styles = useStyles();
  const { width } = useWindowDimensions();
  const scale = Math.min(GROWS, useTextScale());
  const size = Math.min(36 * scale, (width - 2 * EDGE) / 7);
  const round = { width: size, height: size, borderRadius: size / 2 };
  return (
    <View style={styles.week}>
      {days.map((d, i) => {
        // A planned day that went by looks like any other, and today's is done once you trained.
        const planned =
          !d.trained && (d.isToday || d.isFuture)
            ? routines
                .filter((r) => r.weekdays.some((w) => w === i + 1))
                .map((r) => r.name)
            : [];
        const label = labelOf(d, planned);
        const cell = (
          <>
            <Text
              role="minimum"
              style={[styles.letter, d.isToday && styles.letterToday]}
              maxFontSizeMultiplier={GROWS}
            >
              {d.letter}
            </Text>
            <View
              // So a day that fills in later keeps its radius on Android.
              collapsable={false}
              style={[
                styles.day,
                round,
                d.trained && styles.trained,
                d.isToday && styles.today,
              ]}
            >
              {d.trained ? (
                <Tick size={22 * scale} on={d.isToday ? "accent" : "tint"} />
              ) : (
                <Text
                  style={[styles.number, d.isToday && styles.onAccent]}
                  maxFontSizeMultiplier={GROWS}
                >
                  {d.dayOfMonth}
                </Text>
              )}
            </View>
            <View style={[styles.dot, planned.length > 0 && styles.dotOn]} />
          </>
        );
        return d.trained ? (
          <Pressable
            key={d.date}
            feedback="dim"
            style={styles.box}
            onPress={() => onDay(d)}
            accessibilityRole="button"
            accessibilityLabel={label}
            accessibilityHint="Shows the workout"
          >
            {cell}
          </Pressable>
        ) : (
          <View
            key={d.date}
            style={styles.box}
            accessible
            accessibilityLabel={label}
          >
            {cell}
          </View>
        );
      })}
    </View>
  );
}

/** The kit's check in the accent, dark enough to see on what's behind it. */
export function Tick({
  size,
  on,
}: {
  size: number;
  on: "page" | "tint" | "accent";
}) {
  const styles = useStyles();
  return (
    <RNText
      accessible={false}
      aria-hidden
      importantForAccessibility="no-hide-descendants"
      allowFontScaling={false}
      style={[
        styles.tick,
        { width: size, height: size, fontSize: size, lineHeight: size },
        on === "tint" && styles.tickOnTint,
        on === "accent" && styles.onAccent,
      ]}
    >
      {String.fromCharCode(glyphs.check)}
    </RNText>
  );
}

/** Less than the page's own, so the letters line up with the words above and below. */
const EDGE = 8;

const useStyles = themedStyles((c) => {
  const tint = blend(c.background, c.accent, 0.24);
  return {
    week: { flexDirection: "row", paddingHorizontal: EDGE },
    box: { flex: 1, alignItems: "center", gap: 4, minHeight: 48 },
    letter: { textAlign: "center" },
    letterToday: {
      color: readable(c.accent, [c.background], 4.5),
      fontWeight: "600",
    },
    day: { alignItems: "center", justifyContent: "center" },
    trained: { backgroundColor: tint },
    today: { backgroundColor: c.accent },
    number: { fontWeight: "600" },
    onAccent: { color: c.onAccent },
    // Always there, so a plan moves nothing.
    dot: { width: 5, height: 5, borderRadius: 2.5 },
    dotOn: { backgroundColor: c.text },
    tick: {
      fontFamily: ICON_FONT,
      includeFontPadding: false,
      textAlign: "center",
      color: readable(c.accent, [c.background], 3),
    },
    tickOnTint: { color: readable(c.accent, [tint], 3) },
  };
});
