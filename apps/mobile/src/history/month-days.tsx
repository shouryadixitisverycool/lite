// A month with you on each day you trained.
import { memo } from "react";
import { Image, useWindowDimensions, View } from "react-native";
import { localDateKey } from "@/friends/stats";
import { monthWeeks } from "@/recap/logic";
import { Icon } from "@/ui/icon";
import { Pressable } from "@/ui/pressable";
import { Text, themedStyles, useColors } from "@/ui/theme";
import type { Month, Trained } from "./trained";
import { SMALL, useBodyPicture } from "./your-pictures";

export const keyOf = (w: Trained) => localDateKey(w.startMs);
const LETTERS = ["M", "T", "W", "T", "F", "S", "S"];
const GAP = 4;

const cellOf = (width: number) => Math.floor((width - 32 - GAP * 6) / 7);

/** The letters over the days. */
export function Weekdays() {
  const styles = useStyles();
  const cell = cellOf(useWindowDimensions().width);
  return (
    <View style={styles.week} aria-hidden>
      {LETTERS.map((l, i) => (
        <Text
          // biome-ignore lint/suspicious/noArrayIndexKey: weekdays are positional
          key={i}
          role="minimum"
          style={[styles.letter, { width: cell }]}
          maxFontSizeMultiplier={1.5}
        >
          {l}
        </Text>
      ))}
    </View>
  );
}

const weeksOf = (month: Month) => {
  const d = new Date(month.startMs);
  const trained = new Set(
    month.items.map((w) => new Date(w.startMs).getDate()),
  );
  return monthWeeks(d.getFullYear(), d.getMonth() + 1, []).map((days) => ({
    days,
    off: !days.some((p) => p && trained.has(p.day)),
  }));
};

/** How tall a month's days are. A week off takes less room. */
export const heightOf = (month: Month) =>
  weeksOf(month).reduce((h, w) => h + (w.off ? OFF : CELL) + GAP, -GAP);

/** How far down a day's week starts. */
export const topOf = (month: Month, key: string) => {
  const weeks = weeksOf(month);
  const day = Number(key.slice(-2));
  const at = weeks.findIndex((w) => w.days.some((p) => p?.day === day));
  return weeks
    .slice(0, Math.max(0, at))
    .reduce((h, w) => h + (w.off ? OFF : CELL) + GAP, 0);
};

/** You on each day you trained, lit up by what you trained. */
export const MonthDays = memo(function MonthDays({
  month,
  nowMs,
  picked,
  onPick,
}: {
  month: Month;
  nowMs: number;
  /** The chosen day, when it's in this month. */
  picked: string | null;
  onPick: (key: string) => void;
}) {
  const styles = useStyles();
  const cell = cellOf(useWindowDimensions().width);
  const d = new Date(month.startMs);
  const byDay = new Map<number, Trained[]>();
  for (const w of month.items) {
    const day = new Date(w.startMs).getDate();
    byDay.set(day, [...(byDay.get(day) ?? []), w]);
  }
  const today = localDateKey(nowMs);
  return (
    <View style={styles.weeks}>
      {weeksOf(month).map(({ days, off }, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: weeks are positional
        <View key={i} style={styles.week}>
          {days.map((place, j) => {
            const there = place && byDay.get(place.day);
            const key =
              place &&
              localDateKey(
                new Date(d.getFullYear(), d.getMonth(), place.day).getTime(),
              );
            return there && key ? (
              <Day
                key={key}
                day={place.day}
                dayKey={key}
                items={there}
                width={cell}
                picked={picked === key}
                today={key === today}
                onPick={onPick}
              />
            ) : (
              <View
                // biome-ignore lint/suspicious/noArrayIndexKey: days are positional
                key={j}
                style={[styles.rest, { width: cell }, off && styles.off]}
              >
                {place && (
                  <Text
                    role="minimum"
                    style={key === today && styles.today}
                    maxFontSizeMultiplier={1.5}
                    accessibilityLabel={
                      key === today ? `${place.day}, today` : undefined
                    }
                  >
                    {place.day}
                  </Text>
                )}
              </View>
            );
          })}
        </View>
      ))}
    </View>
  );
});

function Day({
  day,
  dayKey,
  items,
  width,
  picked,
  today,
  onPick,
}: {
  day: number;
  dayKey: string;
  items: readonly Trained[];
  width: number;
  picked: boolean;
  today: boolean;
  onPick: (key: string) => void;
}) {
  const styles = useStyles();
  const c = useColors();
  const muscles = [...new Set(items.flatMap((w) => w.workout.primaryMuscles))];
  const { uri } = useBodyPicture(muscles, SMALL, c.surface);
  const record = items.some((w) => w.best?.record);
  return (
    <Pressable
      feedback="dim"
      haptic="tick"
      collapsable={false}
      style={[styles.day, { width }, picked && styles.picked]}
      onPress={() => onPick(dayKey)}
      accessibilityRole="button"
      accessibilityState={{ selected: picked }}
      accessibilityLabel={[
        today && "Today",
        String(day),
        ...items.map((w) => w.title),
        record && "New best",
      ]
        .filter(Boolean)
        .join(", ")}
    >
      {uri && <Image source={{ uri }} style={styles.body} accessible={false} />}
      <Text
        role="minimum"
        style={[styles.dayNumber, today && styles.today]}
        maxFontSizeMultiplier={1.5}
      >
        {day}
      </Text>
      {record && (
        <View style={styles.record}>
          <Icon name="arrow_upward" size="tiny" color="onAccent" />
        </View>
      )}
    </Pressable>
  );
}

const OFF = 44;
const CELL = 88;
const useStyles = themedStyles((c) => ({
  week: { flexDirection: "row", gap: GAP },
  letter: { textAlign: "center" },
  rest: { height: CELL, alignItems: "center", paddingTop: 4 },
  // A week off takes less room.
  off: { height: OFF },
  weeks: { gap: GAP },
  today: { color: c.text, fontWeight: "700", textDecorationLine: "underline" },
  day: {
    height: CELL,
    borderRadius: 8,
    borderWidth: 2,
    borderColor: c.surface,
    backgroundColor: c.surface,
    overflow: "hidden",
    alignItems: "center",
  },
  picked: { borderColor: c.text },
  body: { position: "absolute", bottom: -2, width: 66, height: 66 },
  dayNumber: {
    position: "absolute",
    top: 0,
    left: 4,
    color: c.text,
    fontWeight: "600",
  },
  record: {
    position: "absolute",
    bottom: 2,
    right: 2,
    width: 14,
    height: 14,
    borderRadius: 4,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: c.accent,
  },
}));
