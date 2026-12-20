import {
  gramsToUnit,
  resolveExercise,
  type Uuid,
  type WeightUnit,
} from "@lite/core";
import {
  Stack,
  useFocusEffect,
  useLocalSearchParams,
  useRouter,
} from "expo-router";
import { useCallback, useState } from "react";
import { ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useAppStore } from "@/data/app-store";
import { useExerciseCatalog } from "@/exercises/use-exercise-catalog";
import { Button } from "@/ui/button";
import { Text, themedStyles } from "@/ui/theme";
import { lastTimeLabel, type WeightReps } from "@/workout/logic";
import { PrArrow } from "@/workout/pr-mark";
import {
  readWorkoutSummary,
  type SummaryEntry,
  type WorkoutSummary,
} from "@/workout/read-history";
import {
  bestsOf,
  clockTime,
  dateLabel,
  dialLaps,
  minutesBetween,
  recordRows,
  sinceLabel,
  thousands,
  volumeG,
  weightRange,
} from "@/workout/summary-logic";

/**
 * A finished workout: the hour dial, totals, new bests and each exercise's sets (spec, "Finish").
 * `done=1` is the screen right after Finish, which ends with Done; from history it has the stack back button.
 */
export default function SummaryScreen() {
  const styles = useStyles();
  const app = useAppStore();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const catalog = useExerciseCatalog();
  const { id, done } = useLocalSearchParams<{ id: Uuid; done?: string }>();
  const [summary, setSummary] = useState<WorkoutSummary | null | undefined>(
    undefined,
  );
  useFocusEffect(
    useCallback(() => {
      void app.store
        .read((db) => readWorkoutSummary(db, app.ownerId, id))
        .then(setSummary);
    }, [app, id]),
  );
  const afterFinish = done === "1";
  const header = (
    <Stack.Screen options={{ title: "", headerShown: !afterFinish }} />
  );
  if (summary === undefined || !catalog.ready) return header;
  if (summary === null)
    return (
      <View style={styles.pad}>
        {header}
        <Text>This workout isn't on this phone.</Text>
      </View>
    );

  const unit = app.weightUnit;
  const endMs = summary.finishedAtMs ?? Date.now();
  const minutes = minutesBetween(summary.startedAtMs, endMs);
  const sets = summary.entries.flatMap((e) => e.sets);
  const name = (e: SummaryEntry) =>
    resolveExercise(e.exerciseId, catalog.customById)?.name ??
    "Unknown exercise";
  const records = summary.entries.flatMap((e) =>
    e.records
      ? [
          {
            entry: e,
            rows: recordRows(
              e.records.kinds,
              e.records.before,
              // Core leaves warm-ups out of records.
              bestsOf(e.sets.filter((s) => s.type !== "warmup")),
              unit,
            ),
          },
        ]
      : [],
  );

  return (
    <View
      style={[styles.screen, afterFinish && { paddingTop: insets.top + 12 }]}
    >
      {header}
      <ScrollView contentContainerStyle={styles.scroll}>
        <View style={styles.pad}>
          <Text role="title">{summary.title}</Text>
          <Text role="small">{dateLabel(summary.startedAtMs)}</Text>
        </View>
        <View style={styles.hero}>
          <View
            style={styles.dialColumn}
            accessible
            accessibilityLabel={`${minutes} minutes, ${clockTime(summary.startedAtMs)} to ${clockTime(endMs)}`}
          >
            <Dial
              startMinute={new Date(summary.startedAtMs).getMinutes()}
              minutes={minutes}
            />
            <Text role="minimum" style={styles.range}>
              {clockTime(summary.startedAtMs)} to {clockTime(endMs)}
            </Text>
          </View>
          <Stat value={String(sets.length)} label="sets" />
          <Stat
            value={thousands(gramsToUnit(volumeG(sets), unit))}
            label={`${unit} lifted`}
          />
        </View>
        {records.length > 0 && (
          <View style={styles.block}>
            <Text role="heading">New bests</Text>
            {records.map(({ entry, rows }) => (
              <View key={entry.id} style={styles.recordGroup}>
                <Text style={styles.strong}>{name(entry)}</Text>
                {rows.map((r) => (
                  <View
                    key={r.kind}
                    style={styles.record}
                    accessible
                    accessibilityLabel={`${r.label}, ${r.before === null ? "" : `${r.before} to `}${r.after} ${r.unit}`}
                  >
                    <Text role="small" style={styles.grow}>
                      {r.label}
                    </Text>
                    {r.before !== null && (
                      <>
                        <Text role="date" style={styles.was}>
                          {r.before}
                        </Text>
                        <Text role="small">→</Text>
                      </>
                    )}
                    <Text role="date">{r.after}</Text>
                    <Text role="small">{r.unit}</Text>
                  </View>
                ))}
              </View>
            ))}
          </View>
        )}
        {summary.entries.map((e) => (
          <ExerciseBlock
            key={e.id}
            entry={e}
            name={name(e)}
            unit={unit}
            startedAtMs={summary.startedAtMs}
          />
        ))}
        {summary.entries.length === 0 && (
          <Text role="small" style={styles.block}>
            No sets were logged.
          </Text>
        )}
      </ScrollView>
      {afterFinish && (
        <View style={[styles.footer, { paddingBottom: insets.bottom + 16 }]}>
          <Text role="small">Your friends see this workout.</Text>
          <Button
            label="Done"
            kind="primary"
            onPress={() =>
              router.canGoBack() ? router.back() : router.replace("/")
            }
          />
        </View>
      )}
    </View>
  );
}

/** The hour dial: one tick per minute, lit clockwise from the start minute; a second lap lights the inner ring (spec call 17). */
function Dial(props: { startMinute: number; minutes: number }) {
  const styles = useStyles();
  const laps = dialLaps(props.minutes);
  return (
    <View style={styles.dial}>
      {[0, 1].flatMap((ring) =>
        ring === 1 && props.minutes <= 60
          ? []
          : Array.from({ length: 60 }, (_, i) => (
              // A full-size layer turned about the dial's centre, with the tick at its top.
              <View
                // biome-ignore lint/suspicious/noArrayIndexKey: a tick is its position on the dial
                key={`${ring}-${i}`}
                style={[
                  styles.tickLayer,
                  {
                    transform: [
                      { rotate: `${(props.startMinute + i) * 6}deg` },
                    ],
                  },
                ]}
              >
                <View
                  style={[
                    styles.tick,
                    ring === 1 && styles.innerTick,
                    i < (laps[ring] ?? 0) && styles.tickLit,
                  ]}
                />
              </View>
            )),
      )}
      <Text role="date" style={styles.dialMinutes}>
        {props.minutes}
      </Text>
      <Text role="minimum">min</Text>
    </View>
  );
}

function Stat(props: { value: string; label: string }) {
  const styles = useStyles();
  return (
    <View>
      <Text role="date" style={styles.stat}>
        {props.value}
      </Text>
      <Text role="small">{props.label}</Text>
    </View>
  );
}

/** One exercise: its volume, weight and logged sets as cells, then last time's sets as dashed cells. */
function ExerciseBlock(props: {
  entry: SummaryEntry;
  name: string;
  unit: WeightUnit;
  startedAtMs: number;
}) {
  const styles = useStyles();
  const { entry, unit } = props;
  const vol = volumeG(entry.sets);
  const lastVol = volumeG(entry.lastTime);
  const diff = gramsToUnit(Math.abs(vol - lastVol), unit);
  const when =
    entry.lastTimeAtMs === null
      ? null
      : lastTimeLabel(entry.lastTimeAtMs, props.startedAtMs);
  const lastTop = Math.max(...entry.lastTime.map((s) => s.weightG ?? 0));
  return (
    <View style={styles.block}>
      <View style={styles.row}>
        <Text style={[styles.strong, styles.grow]}>{props.name}</Text>
        <Text role="small">
          {thousands(gramsToUnit(vol, unit))} {unit}
        </Text>
      </View>
      <View style={styles.cellsRow}>
        <Text role="small" style={styles.cellsLabel}>
          {weightRange(entry.sets, unit) ?? ""}
        </Text>
        <Cells sets={entry.sets} kind="done" />
      </View>
      {when !== null && entry.lastTime.length > 0 && (
        <>
          <View style={styles.cellsRow}>
            <Text role="small" style={styles.cellsLabel}>
              {when}
              {lastTop > 0 ? ` ${gramsToUnit(lastTop, unit)}` : ""}
            </Text>
            <Cells sets={entry.lastTime} kind="past" />
          </View>
          {diff > 0 && entry.lastTimeAtMs !== null && (
            <Text role="small" style={styles.compare}>
              {thousands(diff)} {unit} {vol > lastVol ? "more" : "less"} than{" "}
              {sinceLabel(entry.lastTimeAtMs, props.startedAtMs)}
            </Text>
          )}
        </>
      )}
    </View>
  );
}

function Cells(props: {
  sets: readonly (WeightReps & { prKinds?: string[] })[];
  kind: "done" | "past";
}) {
  const styles = useStyles();
  return (
    <View style={styles.cells}>
      {props.sets.map((s, i) => {
        const pr = (s.prKinds?.length ?? 0) > 0;
        return (
          <View
            // biome-ignore lint/suspicious/noArrayIndexKey: last time's sets have no ids, and a finished workout's cells don't move
            key={i}
            style={[
              styles.cell,
              props.kind === "done" ? styles.cellDone : styles.cellPast,
            ]}
            accessible
            accessibilityLabel={`${s.reps ?? 0} reps${pr ? ", new best" : ""}`}
          >
            {pr && (
              <View style={styles.cellArrow}>
                <PrArrow size={8} />
              </View>
            )}
            <Text
              style={[
                styles.cellText,
                props.kind === "done" ? styles.onDone : styles.pastText,
              ]}
            >
              {s.reps ?? "–"}
            </Text>
          </View>
        );
      })}
    </View>
  );
}

const DIAL = 120;

const useStyles = themedStyles((c) => ({
  screen: { flex: 1, backgroundColor: c.background },
  scroll: { paddingBottom: 16 },
  pad: { paddingHorizontal: 16, paddingBottom: 16 },
  grow: { flex: 1, minWidth: 0 },
  strong: { fontWeight: "600" },
  row: { flexDirection: "row", alignItems: "center", gap: 8 },
  hero: {
    flexDirection: "row",
    alignItems: "center",
    gap: 20,
    paddingHorizontal: 16,
    paddingBottom: 8,
  },
  dialColumn: { alignItems: "center" },
  range: { marginTop: 4 },
  dial: {
    width: DIAL,
    height: DIAL,
    alignItems: "center",
    justifyContent: "center",
  },
  tickLayer: {
    position: "absolute",
    top: 0,
    left: 0,
    width: DIAL,
    height: DIAL,
    alignItems: "center",
  },
  tick: {
    width: 2.5,
    height: 9,
    marginTop: 4,
    borderRadius: 1,
    backgroundColor: c.line,
  },
  innerTick: { marginTop: 16 },
  tickLit: { backgroundColor: c.primary },
  dialMinutes: { fontSize: 36, lineHeight: 36 },
  stat: { fontSize: 44, lineHeight: 44 },
  block: {
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderTopWidth: 1,
    borderColor: c.line,
  },
  recordGroup: { marginTop: 10 },
  record: {
    flexDirection: "row",
    alignItems: "baseline",
    gap: 8,
    paddingVertical: 4,
  },
  was: { color: c.muted },
  cellsRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    marginTop: 8,
  },
  cellsLabel: { minWidth: 64 },
  cells: { flex: 1, flexDirection: "row", flexWrap: "wrap", gap: 6 },
  cell: {
    width: 36,
    height: 36,
    borderRadius: 8,
    alignItems: "center",
    justifyContent: "center",
  },
  // The done colour marks logged sets and nothing else (docs/UI.md).
  cellDone: { backgroundColor: c.done },
  cellPast: {
    borderWidth: 1.5,
    borderStyle: "dashed",
    borderColor: c.line,
  },
  cellArrow: { position: "absolute", top: 3, right: 3 },
  cellText: { fontSize: 16, fontWeight: "600" },
  onDone: { color: c.onDone },
  pastText: { color: c.muted, fontWeight: "400" },
  compare: { marginTop: 8 },
  footer: { paddingHorizontal: 16, paddingTop: 8, gap: 12 },
}));
