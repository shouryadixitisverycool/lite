import {
  readSelfHome,
  resolveExerciseName,
  type SqlDatabase,
  type Uuid,
} from "@lite/core";
import { type Href, useRouter } from "expo-router";
import { useCallback } from "react";
import { View } from "react-native";
import { useCrew } from "@/crew/crew-store";
import { warmest } from "@/crew/heat";
import { type Best, PersonPage } from "@/crew/person-page";
import { useAppStore } from "@/data/app-store";
import { useExerciseCatalog } from "@/exercises/use-exercise-catalog";
import { useSelfRead } from "@/history/use-self-read";
import { Key, T } from "@/ui/kit";

/** Your best working set per lift, strongest first. The same ranking a friend's page uses. */
async function readMyBests(
  db: SqlDatabase,
  ownerId: Uuid,
): Promise<Omit<Best, "name">[]> {
  const rows = await db.all<{
    exerciseId: Uuid;
    weightG: number;
    reps: number;
  }>(
    `SELECT e.exercise_id AS exerciseId, s.weight_g AS weightG, s.reps AS reps,
            MAX(CASE WHEN s.reps = 1 THEN s.weight_g * 30 ELSE s.weight_g * (30 + s.reps) END) AS score
     FROM sets s
     JOIN exercise_entries e ON e.id = s.entry_id
     JOIN workouts w ON w.id = s.workout_id
     WHERE s.owner_id = ? AND w.finished_at IS NOT NULL AND s.completed_at IS NOT NULL
       AND s.type != 'warmup' AND s.weight_g > 0 AND s.reps > 0
     GROUP BY e.exercise_id ORDER BY score DESC LIMIT 40`,
    [ownerId],
  );
  return rows.map(({ exerciseId, weightG, reps }) => ({
    exerciseId,
    weightG: Number(weightG),
    reps: Number(reps),
  }));
}

/** You. */
export default function YouScreen() {
  const app = useAppStore();
  const router = useRouter();
  const crew = useCrew();
  const catalog = useExerciseCatalog();
  const read = useCallback(
    async (db: SqlDatabase, nowMs: number) => ({
      home: await readSelfHome(db, {
        ownerId: app.ownerId,
        nowMs,
        calendarDays: 90,
        recentWorkoutsLimit: 8,
        incomingReactionsLimit: 1,
      }),
      bests: await readMyBests(db, app.ownerId),
      name: (
        await db.get<{ n: string | null }>(
          "SELECT display_name AS n FROM profiles WHERE id = ?",
          [app.ownerId],
        )
      )?.n,
    }),
    [app.ownerId],
  );
  const { data, nowMs } = useSelfRead(read, "Couldn't load your page");
  const heat = crew.heatOf(app.ownerId);
  const name = data?.name?.trim() || app.session.user.username;
  const home = data?.home;
  return (
    <PersonPage
      person={crew.me}
      name={name}
      heat={heat}
      stats={{
        workouts: home?.stats.totalWorkouts ?? 0,
        month: home?.stats.workoutsLast30Days ?? 0,
        volumeG: home?.stats.totalVolumeG ?? 0,
        sets: home?.stats.totalCompletedSets ?? 0,
      }}
      streak={home?.streak.currentStreakWeeks ?? 0}
      best={home?.streak.longestStreakWeeks ?? 0}
      trainedDays={home?.trainedDays ?? []}
      days={90}
      nowMs={nowMs + (home?.serverClockOffsetMs ?? 0)}
      bests={(data?.bests ?? []).map((b) => ({
        ...b,
        name:
          resolveExerciseName(b.exerciseId, catalog.customById) ??
          "Unknown exercise",
      }))}
      workouts={(home?.recentWorkouts ?? []).map((w) => ({
        id: w.id,
        title: w.title,
        startedAt: w.startedAt,
        records: w.prCount,
        work: w.exercisesPreview.map((e) => ({
          exerciseId: e.exerciseId,
          sets: e.completedSetCount,
        })),
      }))}
      onWorkout={(id) =>
        router.push({ pathname: "/history/[id]", params: { id } })
      }
      onLift={(id) =>
        router.push({ pathname: "/exercises/[id]", params: { id } })
      }
      onMuscle={(muscle) =>
        router.push({
          pathname: "/exercises",
          params: { muscle },
        } as unknown as Href)
      }
      spoken={`You. ${warmest(heat, 6).length > 0 ? `Warm: ${warmest(heat, 6).join(", ").replaceAll("_", " ")}` : "Rested"}`}
      top={
        <>
          <Key
            icon="search"
            label="Exercises"
            onPress={() => router.push("/exercises")}
          />
          <Key
            icon="gear"
            label="Settings"
            onPress={() => router.push("/settings")}
          />
        </>
      }
      footer={
        (home?.stats.totalWorkouts ?? 0) >
        (home?.recentWorkouts.length ?? 0) ? (
          <View style={{ alignItems: "center" }}>
            <Key
              icon="days"
              label="All your workouts"
              size={60}
              onPress={() => router.push("/history")}
            />
          </View>
        ) : home && home.stats.totalWorkouts === 0 ? (
          <T tone="soft">Your workouts will stand here.</T>
        ) : null
      }
    />
  );
}
