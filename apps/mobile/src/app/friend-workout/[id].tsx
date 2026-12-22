import {
  type FriendWorkoutDetail,
  readFriendWorkoutDetail,
  resolveExercise,
  type SqlDatabase,
} from "@lite/core";
import { type Href, useLocalSearchParams, useRouter } from "expo-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { type ScrollViewInstance, StyleSheet, View } from "react-native";
import { useCrew } from "@/crew/crew-store";
import { Gone } from "@/crew/gone";
import { heatOf, muscleIndex, readMuscles } from "@/crew/heat";
import { type Lift, Lifts } from "@/crew/lifts";
import { meeting, slap } from "@/crew/meet";
import { Place } from "@/crew/place";
import { Num } from "@/crew/rows";
import { useAppStore } from "@/data/app-store";
import { useHiddenFriends, useToggleReaction } from "@/friends/actions";
import { useCopyFriendWorkout } from "@/friends/copy";
import { durationLabel, elapsedLabel, whenLabel } from "@/friends/logic";
import { countLabel, noteText, volumeLabel } from "@/friends/stats";
import { useFocusedRead } from "@/friends/use-focused-read";
import type { CameraSpec, FigureSpec } from "@/stage/engine";
import { moveFor, moveOf } from "@/stage/moves";
import { BodyTouch, stage } from "@/stage/stage";
import { Bar, Key, T } from "@/ui/kit";

const LIVE_CLOCK_MS = 30_000;

/** A friend's workout. Live, their body does each set as it lands; done, it wears the whole session. */
export default function FriendWorkoutScreen() {
  const app = useAppStore();
  const router = useRouter();
  const crew = useCrew();
  const { id } = useLocalSearchParams<{ id: string }>();
  const read = useCallback(
    async (db: SqlDatabase, nowMs: number) => {
      const detail = await readFriendWorkoutDetail(db, {
        workoutId: id,
        nowMs,
      });
      return {
        detail,
        muscles: await readMuscles(
          db,
          detail?.entries.map((e) => e.entry.exerciseId) ?? [],
        ),
      };
    },
    [id],
  );
  const { data, nowMs, refresh, refreshing, onRefresh } = useFocusedRead(read, {
    errorTitle: "Couldn't load the workout",
    clockMs: LIVE_CLOCK_MS,
  });
  const react = useToggleReaction(refresh);
  const hidden = useHiddenFriends();
  const { copy, saveRoutine, busy } = useCopyFriendWorkout(id);
  const [five, setFive] = useState(0);
  const detail: FriendWorkoutDetail | null | undefined = data?.detail;
  const person = crew.personOf(detail?.owner.userId ?? "");
  const { me } = crew;

  const heat = useMemo(
    () =>
      heatOf(
        (detail?.entries ?? []).map((e) => ({
          ...(data?.muscles.get(e.entry.exerciseId) ?? {
            primary: [],
            secondary: [],
          }),
          sets: e.sets.length,
        })),
      ),
    [detail, data?.muscles],
  );
  // The set that landed since the last look: they do it, here, now.
  const count = detail?.completedSetCount ?? 0;
  const latest = detail?.entries
    .flatMap((e) =>
      e.sets.map((s) => ({
        at: s.set.completedAt ?? "",
        x: e.entry.exerciseId,
      })),
    )
    .sort((a, b) => (a.at < b.at ? 1 : -1))[0]?.x;
  const lift = latest ? resolveExercise(latest) : null;
  const move = moveFor(lift);
  const before = useRef<number | null>(null);
  const scroll = useRef<ScrollViewInstance>(null);
  useEffect(() => {
    if (!detail) return;
    if (before.current !== null && count > before.current) {
      stage.play(person.id, move, 1.5);
      stage.pump(person.id, (lift?.primaryMuscles ?? []).map(muscleIndex));
    }
    before.current = count;
  }, [count, detail, lift, move, person.id]);

  // Counts, so a second high five starts over instead of ending with the first.
  const [selfId, theirId] = [me.id, person.id];
  useEffect(() => {
    if (five === 0) return;
    const off = slap(selfId, theirId, 550);
    const t = setTimeout(() => setFive(0), 2600);
    return () => {
      off();
      clearTimeout(t);
    };
  }, [five, selfId, theirId]);
  const live = detail?.isTrainingNow === true;
  const figures = useMemo<FigureSpec[]>(() => {
    if (five)
      return meeting(
        { person: me, heat: crew.heatOf(me.id) },
        { person, heat },
      );
    return [
      {
        id: person.id,
        person,
        at: [0, 0],
        heat,
        ...(live && lift
          ? { move, motion: "reps" as const, yaw: moveOf(move).yaw }
          : {}),
        ring: live ? { progress: 1, tone: "heat", pulse: true } : null,
      },
    ];
  }, [crew.heatOf, five, heat, lift, live, me, move, person]);
  const camera = useMemo<CameraSpec>(() => {
    const tall = live && lift && !five ? (moveOf(move).tall ?? 1.86) : 1.86;
    return {
      at: [0, tall / 2, 0],
      height: tall + 0.2,
      width: five ? 1.9 : 1.7,
      pitch: 0.1,
    };
  }, [five, lift, live, move]);

  const goBack = () =>
    router.canGoBack() ? router.back() : router.replace("/");
  if (detail === undefined) return null;
  if (detail === null || hidden.has(detail.owner.userId))
    return (
      <Gone
        title="This workout is gone"
        message="It was deleted, or you're not friends any more."
        onBack={goBack}
      />
    );

  const name = detail.owner.displayName;
  const serverNow = nowMs + detail.serverClockOffsetMs;
  const title = detail.workout.title.trim() || "Workout";
  const when = live
    ? elapsedLabel(Date.parse(detail.workout.startedAt), serverNow)
    : whenLabel(Date.parse(detail.workout.startedAt), serverNow);
  const time = live
    ? null
    : detail.workout.finishedAt === null
      ? "Not finished"
      : durationLabel(detail.durationMs);
  const note = noteText(detail.workout.notes);
  const lifts: Lift[] = detail.entries.map((e) => ({
    id: e.entry.id,
    exerciseId: e.entry.exerciseId,
    name:
      resolveExercise(e.entry.exerciseId)?.name ??
      e.customExerciseName ??
      "Unknown exercise",
    notes: e.entry.notes,
    supersetGroup: e.entry.supersetGroup,
    sets: e.sets.map(({ set, reactions }) => ({
      ...set,
      by: reactions.map((r) => r.ownerId),
    })),
  }));
  return (
    <Place
      scrollRef={scroll}
      person={person}
      figures={figures}
      camera={camera}
      open={0.5}
      refreshing={refreshing}
      onRefresh={onRefresh}
      touch={
        <BodyTouch
          id={five ? null : person.id}
          style={styles.fill}
          onPerson={() => setFive(0)}
          label={`${name}, ${live ? `training now, ${lift?.name ?? "just started"}` : title}`}
        />
      }
      top={
        <Key
          icon="person"
          label={`${name}'s page`}
          onPress={() =>
            router.push({
              pathname: "/friend/[userId]",
              params: { userId: detail.owner.userId },
            })
          }
        />
      }
      {...(detail.completedSetCount > 0 && {
        dock: (
          <>
            <View style={styles.fill}>
              <Bar
                icon="same"
                label="Do it too"
                spoken={`Copy ${name}'s workout and start it`}
                busy={busy === "copy"}
                disabled={busy !== null}
                onPress={copy}
              />
            </View>
            <Key
              icon="save"
              size={60}
              label="Save as routine"
              busy={busy === "routine"}
              disabled={busy !== null}
              onPress={() => saveRoutine(title)}
            />
          </>
        ),
      })}
    >
      <View>
        <T as="big" numberOfLines={1} accessibilityRole="header">
          {title}
        </T>
        <T
          as="small"
          tone={live ? "heat" : "soft"}
          accessibilityLiveRegion="polite"
        >
          {[name, when, time, live ? countLabel(count, "set") : null]
            .filter(Boolean)
            .join("  ")}
        </T>
      </View>
      {note && <T>{note}</T>}
      {detail.completedSetCount > 0 && (
        <View style={styles.row}>
          {volumeLabel(detail.totalVolumeG, app.weightUnit) && (
            <Num
              value={
                (volumeLabel(detail.totalVolumeG, app.weightUnit) ?? "").split(
                  " ",
                )[0] ?? ""
              }
              unit={app.weightUnit}
              label={`Lifted ${volumeLabel(detail.totalVolumeG, app.weightUnit)}`}
            />
          )}
          <Num
            value={String(detail.completedSetCount)}
            unit="sets"
            label={countLabel(detail.completedSetCount, "set")}
          />
          <Num
            value={String(detail.entries.length)}
            unit={detail.entries.length === 1 ? "lift" : "lifts"}
            label={countLabel(detail.entries.length, "lift")}
          />
        </View>
      )}
      <Lifts
        person={person}
        lifts={lifts}
        unit={app.weightUnit}
        selfId={app.ownerId}
        nameOf={(u) =>
          u === app.ownerId ? "you" : (detail.ownerNames[u] ?? "a friend")
        }
        onLift={(x) =>
          router.push({
            pathname: "/leaderboards",
            params: { exerciseId: x },
          } as unknown as Href)
        }
        onFive={(s, on) => {
          react({
            targetOwnerId: detail.owner.userId,
            workoutId: detail.workout.id,
            setId: s.id,
          });
          setFive(on ? (n) => n + 1 : 0);
          if (on) {
            // The set is down the page; the hands meet at the top of it.
            scroll.current?.scrollTo({ y: 0, animated: !stage.calm });
          }
        }}
      />
    </Place>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  row: { flexDirection: "row", gap: 12 },
});
