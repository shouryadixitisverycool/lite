import type { Achievement, RoutineSummary, Uuid } from "@lite/core";
import { useRouter } from "expo-router";
import { View } from "react-native";
import { Plate } from "@/achievements/components";
import { collection, plateOf, tierTitle, toGo } from "@/achievements/logic";
import type { WeekDay } from "@/history/logic";
import { Icon } from "@/ui/icon";
import { Pressable } from "@/ui/pressable";
import { Text, themedStyles } from "@/ui/theme";

/** The date's size stops growing here, so seven still fit side by side. */
const MAX_SCALE = 1.4;

/**
 * Monday to Sunday. Days you trained are filled and open the workout. Today
 * and days to come are outlined when something is planned. A planned day that
 * went by looks like any other.
 */
export function Week({
  days,
  routines,
  workoutOn,
}: {
  days: readonly WeekDay[];
  routines: readonly RoutineSummary[];
  /** The workout to open for a day, by its date. */
  workoutOn: (date: string) => Uuid | undefined;
}) {
  const styles = useStyles();
  const router = useRouter();
  return (
    <View style={styles.week}>
      {days.map((d, i) => {
        const names = routines
          .filter((r) => r.weekdays.some((w) => w === i + 1))
          .map((r) => r.name);
        const planned =
          !d.trained && (d.isToday || d.isFuture) && names.length > 0;
        const label = [
          `${d.name} ${d.dayOfMonth}`,
          d.isToday && "today",
          d.trained && "trained",
          planned && `${names.join(" and ")} planned`,
        ]
          .filter(Boolean)
          .join(", ");
        const id = d.trained ? workoutOn(d.date) : undefined;
        const cell = (
          <>
            <Text
              role="minimum"
              style={[styles.letter, d.isToday && styles.today]}
              maxFontSizeMultiplier={MAX_SCALE}
            >
              {d.letter}
            </Text>
            <View
              // So a day that fills in later keeps its radius on Android (see AppTabBar).
              collapsable={false}
              style={[
                styles.day,
                planned && styles.dayPlanned,
                d.trained && styles.dayOn,
              ]}
            >
              <Text
                style={[
                  styles.number,
                  d.isFuture && !planned && styles.quiet,
                  d.trained && styles.onAccent,
                ]}
                maxFontSizeMultiplier={MAX_SCALE}
              >
                {d.dayOfMonth}
              </Text>
            </View>
          </>
        );
        return id ? (
          <Pressable
            key={d.date}
            style={styles.dayBox}
            onPress={() =>
              router.push({ pathname: "/history/[id]", params: { id } })
            }
            accessibilityRole="button"
            accessibilityLabel={label}
            accessibilityHint="Shows the workout"
          >
            {cell}
          </Pressable>
        ) : (
          <View
            key={d.date}
            style={styles.dayBox}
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

/** The achievement you're closest to, filling up, and what's left for it. */
export function NextPlate({ list }: { list: readonly Achievement[] | null }) {
  const styles = useStyles();
  const router = useRouter();
  const { nextUp } = collection(list ?? []);
  const tier =
    nextUp?.next && nextUp.tiers.find((t) => t.id === nextUp.next?.tierId);
  const title = nextUp && tier ? tierTitle(nextUp, tier) : null;
  const left = title && nextUp ? toGo(nextUp) : null;
  return (
    <Pressable
      feedback="dim"
      style={styles.next}
      onPress={() => router.push("/achievements")}
      accessibilityRole="button"
      accessibilityLabel={
        title
          ? `Achievements. Next, ${[title, left].filter(Boolean).join(", ")}`
          : "Achievements"
      }
    >
      {nextUp && tier ? (
        <Plate
          size={PLATE}
          amount={plateOf(nextUp, tier)}
          look="ahead"
          fraction={nextUp.next?.fraction ?? 0}
        />
      ) : (
        // Holds its place until the read lands, so nothing under it moves.
        <View style={styles.plateRoom} />
      )}
      <View style={styles.nextText}>
        <Text style={styles.number}>{left ?? "Achievements"}</Text>
        {title && <Text role="small">{title}</Text>}
      </View>
      <Icon name="chevron_right" color="muted" />
    </Pressable>
  );
}

const PLATE = 64;

const useStyles = themedStyles((c) => ({
  week: { flexDirection: "row", gap: 6 },
  dayBox: { flex: 1, gap: 4, alignItems: "stretch" },
  day: {
    height: 44,
    borderRadius: 8,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: c.secondary,
  },
  dayPlanned: {
    backgroundColor: c.background,
    borderWidth: 1.5,
    borderColor: c.text,
  },
  dayOn: { backgroundColor: c.accent },
  number: { fontWeight: "600" },
  quiet: { color: c.muted },
  onAccent: { color: c.onAccent },
  letter: { textAlign: "center" },
  today: { color: c.text, fontWeight: "600" },
  next: { flexDirection: "row", alignItems: "center", gap: 14, minHeight: 80 },
  plateRoom: { width: PLATE, height: PLATE },
  nextText: { flexGrow: 1, flexShrink: 1 },
}));
