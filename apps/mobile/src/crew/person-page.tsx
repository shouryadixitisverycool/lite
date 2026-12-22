// Someone's page, yours or a friend's: their body wearing this week, what it
// has lifted, and every workout as the body it left behind. Touch a muscle to
// ask about it.
import {
  epley1RM,
  formatWeight,
  MUSCLES,
  muscleLabel,
  resolveExercise,
  type SqlDatabase,
  type Uuid,
} from "@lite/core";
import { type ReactNode, useCallback, useMemo, useState } from "react";
import { StyleSheet, View } from "react-native";
import { useAppStore } from "@/data/app-store";
import { setValueLabel, whenLabel } from "@/friends/logic";
import { calendarWeeks, countLabel, streakLabel } from "@/friends/stats";
import { useFocusedRead } from "@/friends/use-focused-read";
import { compactVolume } from "@/history/logic";
import type { CameraSpec, FigureSpec } from "@/stage/engine";
import type { Person } from "@/stage/people";
import { BodyTouch, Follow, stage } from "@/stage/stage";
import { Haptic } from "@/ui/haptic";
import { Icon } from "@/ui/icon";
import { Key, Press, T, useRoom } from "@/ui/kit";
import { useCloseUp } from "./close-up";
import {
  type Heat,
  heatForExercise,
  heatOf,
  muscleIndex,
  readMuscles,
} from "./heat";
import { MiniBody } from "./mini";
import { Place } from "./place";
import { BodyRow, Num } from "./rows";

export interface PastWorkout {
  id: Uuid;
  title: string;
  startedAt: string;
  records: number;
  work: readonly { exerciseId: Uuid; sets: number }[];
}
export interface Best {
  exerciseId: Uuid;
  name: string;
  weightG: number;
  reps: number;
}

const CAMERA: CameraSpec = {
  at: [0, 0.88, 0],
  height: 2.16,
  width: 1.2,
  pitch: 0.1,
};

export function PersonPage({
  person,
  name,
  sub,
  live,
  heat,
  stats,
  streak,
  best,
  trainedDays,
  days,
  nowMs,
  bests,
  workouts,
  onWorkout,
  onLift,
  onMuscle,
  top,
  actions,
  footer,
  refreshing,
  onRefresh,
  more,
  figure,
  hintTurn = true,
  spoken,
}: {
  person: Person;
  name: string;
  sub?: ReactNode;
  live?: ReactNode;
  heat: Heat;
  stats: { workouts: number; month: number; volumeG: number; sets: number };
  streak: number;
  best: number;
  trainedDays: readonly string[];
  days: number;
  nowMs: number;
  bests: readonly Best[];
  workouts: readonly PastWorkout[];
  onWorkout: (id: Uuid) => void;
  onLift: (id: Uuid) => void;
  /** Where a touched muscle leads, beyond filtering this page. */
  onMuscle?: ((muscle: string) => void) | undefined;
  top?: ReactNode;
  actions?: ReactNode;
  footer?: ReactNode;
  refreshing?: boolean | undefined;
  onRefresh?: (() => void) | undefined;
  more?: { busy: boolean; load: () => void } | null | undefined;
  figure?: Partial<FigureSpec> | undefined;
  hintTurn?: boolean | undefined;
  spoken: string;
}) {
  const app = useAppStore();
  const [muscle, setMuscle] = useState<string | null>(null);
  const [allBests, setAllBests] = useState(false);
  const [turned, setTurned] = useState(false);
  const figures = useMemo<FigureSpec[]>(
    () => [
      {
        id: person.id,
        person,
        at: [0, 0],
        heat,
        select: muscle ? muscleIndex(muscle) : -1,
        map: true,
        ...figure,
      },
    ],
    [figure, heat, muscle, person],
  );
  // Someone mid-lift is in motion, so the view stays on all of them.
  const camera = useCloseUp(person.id, figure ? null : muscle, CAMERA);
  const pick = (m: number) => {
    const next = MUSCLES[m];
    if (!next) return;
    Haptic.touch();
    stage.pump(person.id, [m], 0.6);
    setMuscle((old) => (old === next ? null : next));
  };
  const stepMuscle = (d: -1 | 1) => {
    const i = muscle ? muscleIndex(muscle) : d === 1 ? -1 : MUSCLES.length;
    pick((i + d + MUSCLES.length) % MUSCLES.length);
  };
  // Custom lifts have muscles only in the database.
  const ids = [
    ...new Set([
      ...bests.map((b) => b.exerciseId),
      ...workouts.flatMap((w) => w.work.map((x) => x.exerciseId)),
    ]),
  ];
  const key = ids.join();
  const read = useCallback(
    (db: SqlDatabase) => readMuscles(db, key === "" ? [] : key.split(",")),
    [key],
  );
  const { data: muscles } = useFocusedRead(read, {
    errorTitle: "Couldn't load lifts",
  });
  const info = (id: Uuid) =>
    muscles?.get(id) ?? {
      primary: resolveExercise(id)?.primaryMuscles ?? [],
      secondary: resolveExercise(id)?.secondaryMuscles ?? [],
    };
  const works = (id: Uuid) =>
    muscle === null ||
    info(id).primary.includes(muscle) ||
    info(id).secondary.includes(muscle);
  const shownBests = bests.filter((b) => works(b.exerciseId));
  const shownWorkouts = workouts.filter(
    (w) => muscle === null || w.work.some((x) => works(x.exerciseId)),
  );

  return (
    <Place
      person={person}
      figures={figures}
      camera={camera}
      open={0.6}
      top={top}
      refreshing={refreshing}
      onRefresh={onRefresh}
      touch={
        <BodyTouch
          id={person.id}
          style={styles.fill}
          label={spoken}
          onMuscle={pick}
          onSide={() => setTurned(true)}
          onStep={stepMuscle}
          valueText={muscle ? muscleLabel(muscle) : "Whole body"}
        />
      }
      over={
        hintTurn && !turned ? (
          <Follow id={person.id} point="feet" dy={-8} width={80}>
            <Turn />
          </Follow>
        ) : null
      }
    >
      <View style={styles.row}>
        <View style={styles.fill}>
          <T as="big" numberOfLines={1} accessibilityRole="header">
            {name}
          </T>
          {sub}
        </View>
        {muscle && (
          <Press
            label={`${muscleLabel(muscle)}. Clear`}
            onPress={() => setMuscle(null)}
            style={styles.chosen}
          >
            <T as="title">{muscleLabel(muscle)}</T>
            <Clear />
          </Press>
        )}
      </View>
      {live}
      {actions}
      {muscle === null && (
        <>
          <View style={styles.row}>
            <Num
              as="huge"
              value={String(streak)}
              unit={streak === 1 ? "week in a row" : "weeks in a row"}
              label={`Streak: ${streakLabel(streak)}. Best: ${streakLabel(best)}`}
            />
            <Days trained={trainedDays} days={days} nowMs={nowMs} />
          </View>
          <View style={styles.row}>
            <Num
              value={String(stats.workouts)}
              unit="workouts"
              label={`${countLabel(stats.workouts, "workout")}, ${stats.month} in the last 30 days`}
            />
            <Num
              value={String(stats.sets)}
              unit="sets"
              label={countLabel(stats.sets, "set")}
            />
            <Num
              value={
                compactVolume(stats.volumeG, app.weightUnit).split(" ")[0] ?? ""
              }
              unit={app.weightUnit}
              label={`Lifted ${compactVolume(stats.volumeG, app.weightUnit)} in all`}
            />
          </View>
        </>
      )}
      {shownBests.length > 0 && (
        <View>
          {(allBests || muscle ? shownBests : shownBests.slice(0, 4)).map(
            (b) => (
              <BodyRow
                key={b.exerciseId}
                person={person}
                crop
                size={58}
                heat={heatForExercise({
                  primaryMuscles: info(b.exerciseId).primary,
                  secondaryMuscles: info(b.exerciseId).secondary,
                })}
                title={b.name.replace(/ - .*$/, "")}
                label={`Best ${b.name}: ${setValueLabel({ ...b, durationS: null, distanceM: null }, app.weightUnit)}, one rep max about ${formatWeight(Math.round(epley1RM(b.weightG, b.reps) / 500) * 500, app.weightUnit)}`}
                hint="Opens the lift"
                onPress={() => onLift(b.exerciseId)}
                right={
                  <T as="num">
                    {setValueLabel(
                      { ...b, durationS: null, distanceM: null },
                      app.weightUnit,
                    )}
                  </T>
                }
              />
            ),
          )}
          {!allBests && !muscle && shownBests.length > 4 && (
            <View style={styles.center}>
              <Key
                icon="down"
                tone="bare"
                label={`All ${shownBests.length} best lifts`}
                onPress={() => setAllBests(true)}
              />
            </View>
          )}
        </View>
      )}
      {muscle && onMuscle && (
        <Press
          label={`Exercises for ${muscleLabel(muscle)}`}
          onPress={() => onMuscle(muscle)}
          style={styles.find}
        >
          <Find />
          <T as="title">{muscleLabel(muscle)}</T>
        </Press>
      )}
      <Past
        person={person}
        workouts={shownWorkouts}
        info={info}
        nowMs={nowMs}
        onOpen={onWorkout}
      />
      {more && (
        <View style={styles.center}>
          <Key
            icon="down"
            label="Older workouts"
            busy={more.busy}
            onPress={more.load}
          />
        </View>
      )}
      {footer}
    </Place>
  );
}

function Turn() {
  const room = useRoom();
  return <Icon name="turn" size={34} color={room.soft} />;
}
function Clear() {
  const room = useRoom();
  return <Icon name="close" size={18} color={room.ink} />;
}
function Find() {
  const room = useRoom();
  return <Icon name="search" size={24} color={room.ink} />;
}

/** Every workout as the body right after it. The lit parts are what it was for. */
export function Past({
  person,
  workouts,
  info,
  nowMs,
  onOpen,
}: {
  person: Person;
  workouts: readonly PastWorkout[];
  info: (id: Uuid) => {
    primary: readonly string[];
    secondary: readonly string[];
  };
  nowMs: number;
  onOpen: (id: Uuid) => void;
}) {
  const room = useRoom();
  return (
    <View style={styles.past}>
      {workouts.map((w) => {
        const ms = Date.parse(w.startedAt);
        const d = new Date(ms);
        const title = w.title.trim() || "Workout";
        return (
          <View key={w.id} style={styles.pastCell}>
            <Press
              label={`${title}, ${whenLabel(ms, nowMs) ?? ""}${w.records > 0 ? `, ${countLabel(w.records, "record")}` : ""}`}
              hint="Opens the workout"
              onPress={() => onOpen(w.id)}
              style={[styles.pastFace, { backgroundColor: room.pad }]}
            >
              <MiniBody
                person={person}
                size={92}
                heat={heatOf(
                  w.work.map((x) => ({
                    ...info(x.exerciseId),
                    sets: x.sets * 1.6,
                  })),
                )}
              />
              <T
                as="small"
                numberOfLines={1}
              >{`${d.getDate()} ${d.toLocaleDateString("en-US", { month: "short" })}`}</T>
              {w.records > 0 && (
                <View style={styles.peak}>
                  <Icon name="peak" size={18} color={room.heatInk} weight={3} />
                </View>
              )}
            </Press>
          </View>
        );
      })}
    </View>
  );
}

/** Which days they trained, a column a week, today at the end. */
function Days({
  trained,
  days,
  nowMs,
}: {
  trained: readonly string[];
  days: number;
  nowMs: number;
}) {
  const room = useRoom();
  const weeks = calendarWeeks(trained, days, nowMs);
  return (
    <View
      style={styles.days}
      accessible
      accessibilityLabel={`Trained on ${countLabel(trained.length, "day")} of the last ${days}`}
    >
      {weeks.map((w) => (
        <View key={w[0]?.date} style={{ gap: 3 }}>
          {w.map((d) => (
            <View
              key={d.date}
              style={{
                width: 9,
                height: d.trained ? 9 : 3,
                marginVertical: d.trained ? 0 : 3,
                borderRadius: 5,
                backgroundColor: d.inRange
                  ? d.trained
                    ? room.ink
                    : room.shadow
                  : "transparent",
                ...(d.isToday &&
                  !d.trained && {
                    height: 9,
                    marginVertical: 0,
                    backgroundColor: "transparent",
                    borderWidth: 2,
                    borderColor: room.ink,
                  }),
              }}
            />
          ))}
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  row: { flexDirection: "row", alignItems: "center", gap: 12 },
  center: { alignItems: "center" },
  chosen: { flexDirection: "row", alignItems: "center", gap: 8, minHeight: 44 },
  find: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: 56 },
  days: { flexDirection: "row", gap: 3 },
  past: {
    flexDirection: "row",
    flexWrap: "wrap",
    marginHorizontal: -4,
    marginTop: 4,
  },
  pastCell: { width: "25%", padding: 4 },
  pastFace: {
    borderRadius: 24,
    alignItems: "center",
    paddingVertical: 10,
    gap: 4,
  },
  peak: { position: "absolute", top: 8, right: 8 },
});
