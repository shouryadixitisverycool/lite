import {
  MUSCLES,
  readSelfWorkoutDetail,
  resolveExerciseName,
  type SqlDatabase,
} from "@lite/core";
import {
  type Href,
  useLocalSearchParams,
  useNavigation,
  useRouter,
} from "expo-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { StyleSheet, View } from "react-native";
import { useCloseUp } from "@/crew/close-up";
import { useCrew } from "@/crew/crew-store";
import { Gone } from "@/crew/gone";
import { heatOf, muscleIndex, readMuscles } from "@/crew/heat";
import { Lifts } from "@/crew/lifts";
import { Place } from "@/crew/place";
import { Num } from "@/crew/rows";
import { useAppStore } from "@/data/app-store";
import { writeLocal } from "@/data/write";
import { durationLabel } from "@/friends/logic";
import { countLabel, volumeLabel } from "@/friends/stats";
import {
  longDateLabel,
  shortDateLabel,
  vsLastTimeItems,
} from "@/history/logic";
import { useSaveAsRoutine } from "@/history/save-routine";
import { useSelfRead } from "@/history/use-self-read";
import { confirmAction, notify } from "@/settings/confirm";
import type { CameraSpec, FigureSpec } from "@/stage/engine";
import { BodyTouch, stage } from "@/stage/stage";
import { Haptic } from "@/ui/haptic";
import { Icon } from "@/ui/icon";
import { Act, Bar, Key, Sheet, T, useRoom } from "@/ui/kit";
import { NoteField, TitleField, useDrafts } from "@/workout/components";
import { cleanNotes, workoutEdits } from "@/workout/edits";

const CAMERA: CameraSpec = {
  at: [0, 0.98, 0],
  height: 2.16,
  width: 1.4,
  pitch: 0.1,
};

/** Closer, for a day that was all upper body or all legs. */
const HIGH: CameraSpec = {
  at: [0, 1.32, 0],
  height: 1.36,
  width: 1.1,
  pitch: 0,
};
const LOW: CameraSpec = {
  at: [0, 0.52, 0],
  height: 1.2,
  width: 0.96,
  pitch: 0.06,
};
const LEGS: ReadonlySet<string> = new Set([
  "quadriceps",
  "hamstrings",
  "glutes",
  "calves",
  "adductors",
  "abductors",
]);

/** One of your workouts, worn by your body. Straight after finishing, the body celebrates what it earned. */
export default function SelfWorkoutScreen() {
  const app = useAppStore();
  const router = useRouter();
  const navigation = useNavigation();
  const crew = useCrew();
  const { id, fresh } = useLocalSearchParams<{ id: string; fresh?: string }>();
  const read = useCallback(
    async (db: SqlDatabase) => {
      const detail = await readSelfWorkoutDetail(db, {
        ownerId: app.ownerId,
        workoutId: id,
      });
      return detail
        ? {
            detail,
            muscles: await readMuscles(
              db,
              detail.entries.map((e) => e.exerciseId),
            ),
          }
        : null;
    },
    [app.ownerId, id],
  );
  const { data, nowMs, refresh } = useSelfRead(
    read,
    "Couldn't load the workout",
  );
  const { save, saving } = useSaveAsRoutine(id);
  const [menu, setMenu] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [muscle, setMuscle] = useState<string | null>(null);
  const left = useRef(false);
  const drafts = useDrafts();
  const title = useRef<string | null>(null);
  const { me } = crew;
  const detail = data?.detail;
  const heat = useMemo(
    () =>
      heatOf(
        (detail?.entries ?? []).map((e) => ({
          ...(data?.muscles.get(e.exerciseId) ?? {
            primary: [],
            secondary: [],
          }),
          sets: e.sets.filter((s) => s.completedAt !== null).length,
        })),
      ),
    [detail, data?.muscles],
  );
  const figures = useMemo<FigureSpec[]>(
    () => [
      {
        id: me.id,
        person: me,
        at: [0, 0],
        heat,
        select: muscle ? muscleIndex(muscle) : -1,
      },
    ],
    [heat, me, muscle],
  );
  /** Straight after finishing you see all of yourself first, then the view closes in on the work. */
  const [arrived, setArrived] = useState(fresh !== "1");
  useEffect(() => {
    if (arrived) return;
    const t = setTimeout(() => setArrived(true), 3200);
    return () => clearTimeout(t);
  }, [arrived]);
  const worked = useMemo(() => {
    // What the lifts are for, not everything they touch: a squat warms the back
    // too, and a deadlift is filed under it, but both are leg days.
    const main = (detail?.entries ?? [])
      .filter((e) => e.sets.some((s) => s.completedAt !== null))
      .flatMap((e) => data?.muscles.get(e.exerciseId)?.primary ?? [])
      .filter((m) => m !== "lower_back");
    if (!arrived || main.length === 0) return CAMERA;
    if (main.every((m) => LEGS.has(m))) return LOW;
    return main.some((m) => LEGS.has(m)) ? CAMERA : HIGH;
  }, [arrived, data?.muscles, detail]);
  const camera = useCloseUp(me.id, muscle, worked);
  const cheered = useRef(false);
  const records = detail?.prCount ?? 0;
  useEffect(() => {
    if (!detail || fresh !== "1" || cheered.current) return;
    cheered.current = true;
    Haptic.success();
    const t = setTimeout(
      () => stage.play(me.id, "cheer", 0.7, records > 0 ? 5 : 2),
      350,
    );
    return () => clearTimeout(t);
  }, [detail, fresh, me.id, records]);

  const goBack = () =>
    router.canGoBack() ? router.back() : router.replace("/history");
  if (data === undefined || left.current) return null;
  if (data === null || !detail)
    return (
      <Gone
        title="This workout is gone"
        message="It was deleted, maybe on another device."
        onBack={goBack}
      />
    );
  const { workout } = detail;
  if (workout.finishedAt === null)
    return (
      <Gone
        title="You're still training"
        action="Back to it"
        onBack={() => router.dismissTo("/workout" as Href)}
      />
    );

  const edits = workoutEdits(app);
  const write = (fn: Parameters<typeof writeLocal>[1]) =>
    writeLocal(app, fn)
      .then(refresh)
      .then(
        () => true,
        (e: unknown) => {
          notify("Couldn't save", String(e));
          return false;
        },
      );
  const name = workout.title.trim() || "Workout";
  const remove = async () => {
    setMenu(false);
    const ok = await confirmAction({
      title: "Delete workout?",
      message: `"${name}" and its ${countLabel(detail.completedSetCount, "set")}. Records are worked out again. You can't undo this.`,
      confirm: "Delete",
      destructive: true,
    });
    if (!ok) return;
    drafts.drop();
    setDeleting(true);
    writeLocal(app, (tx) => edits.discard(tx, workout.id)).then(
      () => {
        Haptic.confirm();
        void crew.refresh();
        if (!navigation.isFocused()) return;
        left.current = true;
        goBack();
      },
      (e: unknown) => {
        drafts.keep();
        setDeleting(false);
        notify("Couldn't delete workout", String(e));
      },
    );
  };
  const vs = detail.vsLastTime;
  const volume = volumeLabel(detail.totalVolumeG, app.weightUnit);
  const items = vs ? vsLastTimeItems(vs, app.weightUnit) : [];
  return (
    <Place
      person={me}
      figures={figures}
      camera={camera}
      open={0.52}
      touch={
        <BodyTouch
          id={me.id}
          style={styles.fill}
          label={`Your body after ${name}`}
          onMuscle={(m) => {
            Haptic.touch();
            stage.pump(me.id, [m], 0.6);
            setMuscle((old) =>
              old === MUSCLES[m] ? null : (MUSCLES[m] ?? null),
            );
          }}
        />
      }
      top={
        <Key
          icon="more"
          label="Workout options"
          onPress={() => setMenu(true)}
        />
      }
    >
      <View style={styles.row}>
        <View style={styles.fill}>
          <T as="big" numberOfLines={1} accessibilityRole="header">
            {name}
          </T>
          <T
            as="small"
            tone="soft"
            accessibilityLabel={
              longDateLabel(Date.parse(workout.startedAt)) ?? undefined
            }
          >
            {[
              shortDateLabel(Date.parse(workout.startedAt), nowMs),
              durationLabel(detail.durationMs),
            ]
              .filter(Boolean)
              .join("  ")}
          </T>
        </View>
        {records > 0 && <Records n={records} />}
      </View>
      <View style={styles.row}>
        {volume && (
          <Num
            value={volume.split(" ")[0] ?? ""}
            unit={app.weightUnit}
            label={`Lifted ${volume}`}
          />
        )}
        <Num
          value={String(detail.completedSetCount)}
          unit="sets"
          label={countLabel(detail.completedSetCount, "set")}
        />
        <Num
          value={String(detail.totalCompletedReps)}
          unit="reps"
          label={countLabel(detail.totalCompletedReps, "rep")}
        />
      </View>
      {vs && (
        <View
          style={styles.vs}
          accessible
          accessibilityLabel={`Against ${vs.previousTitle || "last time"}, ${shortDateLabel(Date.parse(vs.previousStartedAt), nowMs)}: ${items.map((i) => `${i.label} ${i.value}`).join(", ")}`}
        >
          <Against />
          {items.map((i) => (
            <View key={i.label} style={styles.fill}>
              <T as="num" numberOfLines={1}>
                {i.value.replace(/ (kg|lb)$/, "")}
              </T>
              <T as="small" tone="soft" numberOfLines={1}>
                {/ (kg|lb)$/.test(i.value)
                  ? app.weightUnit
                  : i.label.toLowerCase()}
              </T>
            </View>
          ))}
        </View>
      )}
      {workout.notes ? <T>{workout.notes}</T> : null}
      <Lifts
        person={me}
        unit={app.weightUnit}
        selfId={app.ownerId}
        focus={muscle}
        nameOf={(u) => detail.ownerNames[u] ?? "a friend"}
        onLift={(x) =>
          router.push({ pathname: "/exercises/[id]", params: { id: x } })
        }
        lifts={detail.entries.map((e) => ({
          id: e.id,
          exerciseId: e.exerciseId,
          name:
            e.exerciseName ??
            resolveExerciseName(e.exerciseId, detail.customExerciseNames) ??
            "Unknown exercise",
          notes: e.notes,
          supersetGroup: e.supersetGroup,
          sets: e.sets.map((s) => ({
            ...s,
            by: s.reactions.map((r) => r.reactorId),
          })),
        }))}
      />
      {fresh === "1" && (
        <Bar icon="check" label="Done" onPress={() => router.dismissTo("/")} />
      )}
      <Sheet visible={menu} onClose={() => setMenu(false)} title={name}>
        <TitleField
          value={workout.title}
          drafts={drafts}
          onDraftChange={(t) => {
            title.current = t;
          }}
          onCommit={(t) =>
            write((tx) => edits.meta(tx, workout.id, { title: t }))
          }
        />
        <NoteField
          value={workout.notes ?? ""}
          label="Workout note"
          drafts={drafts}
          onCommit={(t) =>
            write((tx) => edits.meta(tx, workout.id, { notes: cleanNotes(t) }))
          }
        />
        <Act
          icon="save"
          label="Save as routine"
          busy={saving}
          disabled={deleting || detail.completedSetCount === 0}
          onPress={() => {
            drafts.flush();
            setMenu(false);
            save(title.current?.trim() || name);
          }}
        />
        <Act
          icon="trash"
          label="Delete workout"
          danger
          disabled={deleting || saving}
          onPress={() => void remove()}
        />
      </Sheet>
    </Place>
  );
}

function Records({ n }: { n: number }) {
  const room = useRoom();
  return (
    <View
      style={styles.records}
      accessible
      accessibilityLabel={countLabel(n, "record")}
    >
      <Icon name="peak" size={30} color={room.heatInk} weight={3} />
      <T as="big" tone="heat">
        {n}
      </T>
    </View>
  );
}
function Against() {
  const room = useRoom();
  return <Icon name="clock" size={22} color={room.soft} />;
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  row: { flexDirection: "row", alignItems: "center", gap: 12 },
  records: { flexDirection: "row", alignItems: "center", gap: 6 },
  vs: { flexDirection: "row", alignItems: "center", gap: 12 },
});
