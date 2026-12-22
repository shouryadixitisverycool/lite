import {
  type ExerciseProgressRange,
  equipmentLabel,
  exerciseKindLabel,
  MUSCLES,
  muscleLabel,
  readExerciseProgress,
  resolveExercise,
  type SqlDatabase,
} from "@lite/core";
import { type Href, useLocalSearchParams, useRouter } from "expo-router";
import { useCallback, useMemo, useRef, useState } from "react";
import { ScrollView, StyleSheet, View } from "react-native";
import { ProgressLine } from "@/crew/chart";
import { useCrew } from "@/crew/crew-store";
import { Gone } from "@/crew/gone";
import { heatForExercise } from "@/crew/heat";
import { Place } from "@/crew/place";
import { Num } from "@/crew/rows";
import { useAppStore } from "@/data/app-store";
import { writeLocal } from "@/data/write";
import { alertWorkoutFinished } from "@/exercises/alerts";
import { setCustomExerciseArchived } from "@/exercises/data";
import { splitName } from "@/exercises/logic";
import { useExerciseCatalog } from "@/exercises/use-exercise-catalog";
import { countLabel } from "@/friends/stats";
import {
  availableMetrics,
  METRIC_LABELS,
  type ProgressMetric,
} from "@/history/chart";
import { weightOrDash } from "@/history/logic";
import { useSelfRead } from "@/history/use-self-read";
import { notify } from "@/settings/confirm";
import type { CameraSpec, FigureSpec } from "@/stage/engine";
import { moveFor, moveOf } from "@/stage/moves";
import { BodyTouch } from "@/stage/stage";
import { Haptic } from "@/ui/haptic";
import { Act, Bar, Key, Pick, Sheet, T, Token } from "@/ui/kit";

const RANGES: readonly {
  value: ExerciseProgressRange;
  label: string;
  spoken: string;
}[] = [
  { value: "3m", label: "3M", spoken: "3 months" },
  { value: "6m", label: "6M", spoken: "6 months" },
  { value: "1y", label: "1Y", spoken: "1 year" },
  { value: "all", label: "All", spoken: "All time" },
];

/** One lift: your body doing it, lit where it works, and how you've done at it. */
export default function ExerciseDetailsScreen() {
  const app = useAppStore();
  const router = useRouter();
  const { me } = useCrew();
  const { id, workoutId } = useLocalSearchParams<{
    id: string;
    workoutId?: string;
  }>();
  const catalog = useExerciseCatalog();
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const [sheet, setSheet] = useState<"how" | "menu" | null>(null);
  const [range, setRange] = useState<ExerciseProgressRange>("6m");
  const [picked, setPicked] = useState<ProgressMetric | null>(null);
  const exercise = resolveExercise(id, catalog.customById);
  // Tagged with its range, so a slow read never shows old points under a new tab.
  const read = useCallback(
    async (db: SqlDatabase, nowMs: number) => ({
      range,
      result: await readExerciseProgress(db, {
        ownerId: app.ownerId,
        exerciseId: id,
        nowMs,
        range,
      }),
    }),
    [app.ownerId, id, range],
  );
  const { data, nowMs } = useSelfRead(read, "Couldn't load progress");

  const move = moveFor(exercise);
  const shape = moveOf(move);
  const heat = useMemo(() => heatForExercise(exercise), [exercise]);
  const figures = useMemo<FigureSpec[]>(
    () => [
      {
        id: me.id,
        person: me,
        at: [0, 0],
        heat,
        move,
        motion: "reps",
        yaw: shape.yaw,
      },
    ],
    [heat, me, move, shape],
  );
  const camera = useMemo<CameraSpec>(
    () => ({
      at: [0, (shape.tall ?? 1.9) / 2, 0],
      height: (shape.tall ?? 1.9) + 0.14,
      width: 1.7,
      pitch: 0.12,
    }),
    [shape],
  );
  const back = () =>
    router.canGoBack() ? router.back() : router.replace("/exercises");

  if (!catalog.ready) return null;
  if (!exercise)
    return (
      <Gone
        title="Unknown lift"
        message="A friend may have logged it on a newer lite."
        onBack={back}
      />
    );

  const custom = exercise.source === "custom";
  /** One write at a time. `leaves` keeps the guard up, because the screen is closing. */
  const run = <R,>(
    fn: () => Promise<R>,
    after: (r: R) => void,
    leaves: boolean,
  ) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    fn().then(
      (r) => {
        if (!leaves) inFlight.current = false;
        setBusy(false);
        after(r);
      },
      (e: unknown) => {
        inFlight.current = false;
        setBusy(false);
        notify("Couldn't save", String(e));
      },
    );
  };
  const add = () => {
    if (!workoutId) return;
    run(
      () =>
        writeLocal(app, (tx) =>
          app.actions.addExercise(tx, workoutId, exercise.id, {
            entryId: app.newId(),
            setId: app.newId(),
          }),
        ),
      (added) => {
        if (added) Haptic.confirm();
        else alertWorkoutFinished();
        router.dismissTo((added ? "/workout" : "/") as Href);
      },
      true,
    );
  };
  const archive = (archived: boolean) =>
    run(
      async () => {
        await writeLocal(app, (tx) =>
          setCustomExerciseArchived(app.writer, tx, exercise.id, archived),
        );
        await catalog.refresh();
      },
      () => setSheet(null),
      false,
    );
  const progress = data?.result;
  const metrics = availableMetrics(progress?.points ?? []);
  const metric =
    picked !== null && metrics.includes(picked) ? picked : metrics[0];
  const summary = progress?.summary;
  const named = splitName(
    exercise.name,
    exercise.equipment ? equipmentLabel(exercise.equipment) : null,
  );
  return (
    <Place
      person={me}
      figures={figures}
      camera={camera}
      open={0.46}
      touch={
        <BodyTouch
          id={me.id}
          style={styles.fill}
          label={`${exercise.name}. Works ${exercise.primaryMuscles.map(muscleLabel).join(", ") || "nothing listed"}${exercise.secondaryMuscles.length > 0 ? `, helped by ${exercise.secondaryMuscles.map(muscleLabel).join(", ")}` : ""}`}
          onMuscle={(m) => {
            Haptic.touch();
            router.push({
              pathname: "/exercises",
              params: {
                muscle: MUSCLES[m] ?? "",
                ...(workoutId && { workoutId }),
              },
            } as unknown as Href);
          }}
        />
      }
      top={
        <>
          {exercise.instructions.length > 0 && (
            <Key
              icon="how"
              label="How to do it"
              onPress={() => setSheet("how")}
            />
          )}
          <Key
            icon="podium"
            label="Everyone's best"
            onPress={() =>
              router.push({
                pathname: "/leaderboards",
                params: { exerciseId: id },
              } as unknown as Href)
            }
          />
          {custom && (
            <Key
              icon="more"
              label="Exercise options"
              onPress={() => setSheet("menu")}
            />
          )}
        </>
      }
      {...(workoutId !== undefined &&
        !exercise.archived && {
          dock: (
            <View style={styles.fill}>
              <Bar
                icon="plus"
                label="Add"
                spoken="Add to workout"
                busy={busy}
                onPress={add}
              />
            </View>
          ),
        })}
    >
      <View>
        <T
          as="title"
          style={{ fontSize: 26, lineHeight: 30 }}
          accessibilityRole="header"
          accessibilityLabel={exercise.name}
        >
          {named.title}
        </T>
        <T as="small" tone="soft">
          {[
            named.detail,
            exercise.kind === "weightReps"
              ? null
              : exerciseKindLabel(exercise.kind),
            custom ? "yours" : null,
            exercise.archived ? "archived" : null,
          ]
            .filter(Boolean)
            .join("  ")}
        </T>
      </View>
      {summary && summary.totalSessions > 0 && metric && progress ? (
        <>
          <ProgressLine
            key={`${data.range}${metric}`}
            points={progress.points}
            metric={metric}
            unit={app.weightUnit}
            nowMs={nowMs}
          />
          <Pick
            label="Time range"
            value={range}
            options={RANGES}
            onChange={setRange}
          />
          {metrics.length > 1 && (
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={{ gap: 8 }}
            >
              {metrics.map((m) => (
                <Token
                  key={m}
                  role="radio"
                  label={METRIC_LABELS[m]}
                  selected={m === metric}
                  onPress={() => setPicked(m)}
                />
              ))}
            </ScrollView>
          )}
        </>
      ) : null}
      {summary && summary.totalSessions > 0 && !metric && (
        <Pick
          label="Time range"
          value={range}
          options={RANGES}
          onChange={setRange}
        />
      )}
      {summary && (
        <View style={styles.row}>
          {summary.bestWeightG !== null && (
            <Num
              value={weightOrDash(summary.bestWeightG, app.weightUnit)}
              unit="heaviest"
              label={`Heaviest: ${weightOrDash(summary.bestWeightG, app.weightUnit)}`}
            />
          )}
          <Num
            value={String(summary.totalSessions)}
            unit={summary.totalSessions === 1 ? "session" : "sessions"}
            label={countLabel(summary.totalSessions, "session")}
          />
        </View>
      )}
      <Sheet
        visible={sheet !== null}
        onClose={() => setSheet(null)}
        title={exercise.name}
      >
        {sheet === "how" &&
          exercise.instructions.map((line, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: a fixed list, and one library exercise repeats a step word for word.
            <View key={i} style={styles.step}>
              <T as="title" tone="soft">
                {i + 1}
              </T>
              <T style={styles.fill}>{line}</T>
            </View>
          ))}
        {sheet === "menu" && (
          <>
            <Act
              icon="edit"
              label="Edit"
              onPress={() => {
                setSheet(null);
                router.push({ pathname: "/exercises/edit", params: { id } });
              }}
            />
            <Act
              icon="archive"
              label={exercise.archived ? "Bring back" : "Archive"}
              spoken={
                exercise.archived
                  ? "Unarchive"
                  : "Archive. Hides it from the list and keeps its history"
              }
              busy={busy}
              onPress={() => archive(!exercise.archived)}
            />
          </>
        )}
      </Sheet>
    </Place>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  row: { flexDirection: "row", gap: 12 },
  step: { flexDirection: "row", gap: 14 },
});
