import {
  EVEN_SET,
  exerciseNoteId,
  LIBRARY_EXERCISES,
  SyncEngine,
  type SyncStoreTx,
  type SyncTransport,
  type Uuid,
  type Weekday,
} from "@lite/core";
import type { Session } from "@/account/client";
import { DEMO } from "@/demo";
import { seedFakeFriends } from "@/friends/dev-seed";
import { alwaysConnected } from "@/sync/connection";
import { alwaysLive } from "@/sync/live-data";
import type { SyncLoop } from "@/sync/sync-loop";
import type { LocalDb } from "./app-store";
import type { PreviewBootstrap } from "./preview-bootstrap";
import { parsePreviewNow } from "./preview-clock";

const PREVIEW_USER_ID: Uuid = "00000000-0000-7000-8000-000000000001";
const PREVIEW_DEVICE_ID: Uuid = "00000000-0000-7000-8000-000000000002";
const PREVIEW_WORKOUT_ID: Uuid = "00000000-0000-7000-8000-00000000e001";
const PREVIEW_BENCH_ENTRY_ID: Uuid = "00000000-0000-7000-8000-00000000e002";
const PREVIEW_ROW_ENTRY_ID: Uuid = "00000000-0000-7000-8000-00000000e003";
const previewSetId = (n: number): Uuid =>
  `00000000-0000-7000-8000-00000000e1${n.toString(16).padStart(2, "0")}`;

type PreviewSeed = (
  tx: SyncStoreTx,
  ownerId: Uuid,
  nowMs: number,
) => Promise<void>;
let ownSeed: PreviewSeed | null = null;
/** The UI lab (apps/mobile/lab) starts the preview with data of its own. */
export const setPreviewSeed = (seed: PreviewSeed): void => {
  ownSeed = seed;
};

type PreviewMode = "active" | "idle" | null;

function readPreviewMode(): PreviewMode {
  // The demo has nothing else to show, whatever the link says.
  if (DEMO)
    return new URLSearchParams(window.location.search).get("preview") === "idle"
      ? "idle"
      : "active";
  if (!__DEV__) return null;
  if (typeof window !== "undefined") {
    const param = new URLSearchParams(window.location.search)
      .get("preview")
      ?.trim()
      .toLowerCase();
    if (param === "0" || param === "false") return null;
    if (param === "idle") return "idle";
    if (param === "1" || param === "true" || param === "active")
      return "active";
  }
  const env = process.env.EXPO_PUBLIC_WEB_PREVIEW?.trim().toLowerCase();
  if (env === "idle") return "idle";
  if (env === "1" || env === "true" || env === "active") return "active";
  return null;
}

const exerciseId = (name: string): Uuid => {
  const found = LIBRARY_EXERCISES.find((e) => e.name === name);
  if (!found) throw new Error(`exercise library has no ${name}`);
  return found.id;
};

/** `&lift=ez` starts the preview workout with another exercise, to look at its equipment. `&lift=Barbell+Deadlift:180` does it by name and kg. */
const LIFTS: Record<string, [name: string, weightG: number, reps: number]> = {
  bench: ["Barbell Bench Press - Medium Grip", 70_000, 8],
  squat: ["Barbell Squat", 100_000, 5],
  press: ["Dumbbell Shoulder Press", 22_000, 10],
  ez: ["EZ-Bar Curl", 30_000, 10],
  swing: ["One-Arm Kettlebell Swings", 24_000, 12],
  pulldown: ["Wide-Grip Lat Pulldown", 55_000, 10],
  dip: ["Dips - Chest Version", 15_000, 8],
  pullup: ["Weighted Pull Ups", 10_000, 6],
  pushup: ["Pushups", 5_000, 15],
  hang: ["Hanging Leg Raise", 5_000, 12],
  under: ["Inverted Row", 5_000, 10],
  air: ["Bodyweight Squat", 5_000, 15],
  situp: ["3/4 Sit-Up", 5_000, 20],
  lunge: ["Bodyweight Walking Lunge", 5_000, 12],
  back: ["Hyperextensions (Back Extensions)", 5_000, 12],
  kick: ["Leg Lift", 5_000, 12],
  flutter: ["Flutter Kicks", 5_000, 20],
};

async function seedPreviewActiveWorkout(
  tx: SyncStoreTx,
  ownerId: Uuid,
  nowMs: number,
): Promise<void> {
  const ago = (min: number) => new Date(nowMs - min * 60_000).toISOString();
  const lift = new URLSearchParams(window.location.search).get("lift") ?? "";
  const [named = "", kg] = lift.split(":");
  const [name, weightG, reps] =
    (Object.hasOwn(LIFTS, lift) && LIFTS[lift]) ||
    (LIBRARY_EXERCISES.some((e) => e.name === named)
      ? [named, (Number(kg) || 40) * 1000, 8]
      : LIFTS.bench) ||
    [];
  if (!name || !weightG || !reps) return;
  const bench = exerciseId(name);
  const row = exerciseId("Bent Over Barbell Row");

  await tx.upsertWorkout({
    id: PREVIEW_WORKOUT_ID,
    ownerId,
    updatedAt: ago(2),
    title: "Upper",
    notes: null,
    startedAt: ago(14),
    finishedAt: null,
    routineId: null,
    source: "app",
    private: false,
    syncError: false,
  });

  await tx.upsertExerciseNote({
    id: exerciseNoteId(ownerId, bench),
    ownerId,
    updatedAt: ago(2),
    exerciseId: bench,
    text: "Bench at 3, pins at 7",
    syncError: false,
  });

  await tx.upsertEntry({
    id: PREVIEW_BENCH_ENTRY_ID,
    ownerId,
    workoutId: PREVIEW_WORKOUT_ID,
    exerciseId: bench,
    position: 0,
    supersetGroup: null,
    restSeconds: 120,
    notes: null,
    sides: null,
    syncError: false,
  });

  await tx.upsertSet({
    id: previewSetId(1),
    ownerId,
    workoutId: PREVIEW_WORKOUT_ID,
    entryId: PREVIEW_BENCH_ENTRY_ID,
    position: 0,
    type: "normal",
    weightG,
    reps,
    durationS: null,
    distanceM: null,
    rpe: 7,
    completedAt: ago(5),
    ...EVEN_SET,
    prKinds: [],
    syncError: false,
  });
  await tx.upsertSet({
    id: previewSetId(2),
    ownerId,
    workoutId: PREVIEW_WORKOUT_ID,
    entryId: PREVIEW_BENCH_ENTRY_ID,
    position: 1,
    type: "normal",
    weightG: null,
    reps: null,
    durationS: null,
    distanceM: null,
    rpe: null,
    completedAt: null,
    ...EVEN_SET,
    prKinds: [],
    syncError: false,
  });
  await tx.upsertSet({
    id: previewSetId(3),
    ownerId,
    workoutId: PREVIEW_WORKOUT_ID,
    entryId: PREVIEW_BENCH_ENTRY_ID,
    position: 2,
    type: "normal",
    weightG: null,
    reps: null,
    durationS: null,
    distanceM: null,
    rpe: null,
    completedAt: null,
    ...EVEN_SET,
    prKinds: [],
    syncError: false,
  });

  await tx.upsertEntry({
    id: PREVIEW_ROW_ENTRY_ID,
    ownerId,
    workoutId: PREVIEW_WORKOUT_ID,
    exerciseId: row,
    position: 1,
    supersetGroup: null,
    restSeconds: 90,
    notes: null,
    sides: null,
    syncError: false,
  });

  await tx.upsertSet({
    id: previewSetId(4),
    ownerId,
    workoutId: PREVIEW_WORKOUT_ID,
    entryId: PREVIEW_ROW_ENTRY_ID,
    position: 0,
    type: "normal",
    weightG: null,
    reps: null,
    durationS: null,
    distanceM: null,
    rpe: null,
    completedAt: null,
    ...EVEN_SET,
    prKinds: [],
    syncError: false,
  });
  await tx.upsertSet({
    id: previewSetId(5),
    ownerId,
    workoutId: PREVIEW_WORKOUT_ID,
    entryId: PREVIEW_ROW_ENTRY_ID,
    position: 1,
    type: "normal",
    weightG: null,
    reps: null,
    durationS: null,
    distanceM: null,
    rpe: null,
    completedAt: null,
    ...EVEN_SET,
    prKinds: [],
    syncError: false,
  });
}

/** One routine for today, one for other days, one every day and one unscheduled. */
async function seedPreviewRoutines(
  tx: SyncStoreTx,
  ownerId: Uuid,
  nowMs: number,
): Promise<void> {
  const updatedAt = new Date(nowMs - 60 * 60_000).toISOString();
  const today = new Date(nowMs).getDay() || 7;
  const day = (offset: number) => (((today - 1 + offset) % 7) + 1) as Weekday;
  const folderId: Uuid = "00000000-0000-7000-8000-00000000d000";
  await tx.upsertRoutineFolder({
    id: folderId,
    ownerId,
    updatedAt,
    name: "Upper / lower",
    position: 0,
    syncError: false,
  });
  const routines: [string, Uuid | null, Weekday[], string[]][] = [
    [
      "Upper",
      folderId,
      [day(0), day(3)],
      ["Barbell Bench Press - Medium Grip", "Bent Over Barbell Row"],
    ],
    [
      "Lower",
      folderId,
      [day(1), day(4)],
      ["Barbell Squat", "Romanian Deadlift"],
    ],
    [
      "Core",
      null,
      [day(0), day(1), day(2), day(3), day(4), day(5), day(6)],
      ["Plank"],
    ],
    ["Travel", null, [], ["Dumbbell Bench Press", "Dumbbell Bicep Curl"]],
  ];
  for (const [i, [name, folder, weekdays, exercises]] of routines.entries())
    await tx.upsertRoutine({
      id: `00000000-0000-7000-8000-00000000d00${i + 1}`,
      ownerId,
      updatedAt,
      name,
      folderId: folder,
      position: i,
      weekdays: weekdays.sort((a, b) => a - b),
      // The curls are split, with a weaker right.
      rightSides: exercises.includes("Dumbbell Bicep Curl")
        ? [1, 2, 3].map((setNumber) => ({
            exerciseId: exerciseId("Dumbbell Bicep Curl"),
            setNumber,
            weightG: 15_000,
            reps: 10,
            rightWeightG: 12_500,
            rightReps: 10,
          }))
        : [],
      notes: null,
      exercises: exercises.map((e) => ({
        exerciseId: exerciseId(e),
        supersetGroup: null,
        restSeconds: null,
        notes: null,
        sets: [1, 2, 3].map(() => ({
          type: "normal",
          weightG:
            e === "Plank"
              ? null
              : e === "Dumbbell Bicep Curl"
                ? 15_000
                : 60_000,
          reps: e === "Plank" ? null : e === "Dumbbell Bicep Curl" ? 10 : 8,
          durationS: e === "Plank" ? 60 : null,
          distanceM: null,
        })),
      })),
      syncError: false,
    });
}

const offlineTransport: SyncTransport = {
  async getMeta() {
    throw new Error("web preview is offline");
  },
  async push() {
    throw new Error("web preview is offline");
  },
  async pull() {
    throw new Error("web preview is offline");
  },
};

function createOfflineSyncLoop(local: LocalDb, ownerId: Uuid): SyncLoop {
  const engine = new SyncEngine({
    store: local.store,
    transport: offlineTransport,
    selfUserId: ownerId,
    generateId: local.newId,
    recomputePrs: async () => {},
  });
  // Stopped from the start so requestCycle() resolves immediately without
  // network requests or console errors.
  engine.stop();
  return {
    engine,
    // Sample data, so nobody in it has moved on.
    liveData: alwaysLive,
    connection: alwaysConnected,
    recount: () => {},
    refresh: async () => {},
    trigger() {},
    setForeground() {},
    stop() {
      engine.stop();
    },
  };
}

/**
 * Web preview bootstrap, for development and the browser demo. In development, opt in with `?preview=1` (or `?preview=idle`)
 * or `EXPO_PUBLIC_WEB_PREVIEW=1` to skip onboarding with seeded sample data.
 * `&friends=none` leaves the friends out. `&now=<iso-or-ms>` fixes the seeded timestamps.
 */
export async function bootstrapWebPreview(
  local: LocalDb,
): Promise<PreviewBootstrap | null> {
  const mode = ownSeed ? "idle" : readPreviewMode();
  if (!mode) return null;

  const nowMs = parsePreviewNow(
    typeof window !== "undefined" ? window.location.search : "",
  );
  const session: Session = {
    serverUrl: DEMO ? "https://lite.example.com" : "https://preview.local",
    user: {
      id: PREVIEW_USER_ID,
      username: "you",
      createdAt: new Date(nowMs - 90 * 24 * 60 * 60_000).toISOString(),
    },
    deviceId: PREVIEW_DEVICE_ID,
    token: "web-preview-token",
  };

  await local.store.transaction(async (tx) => {
    await tx.upsertProfile({
      id: PREVIEW_USER_ID,
      displayName: "You",
      weightUnit: "kg",
      privateByDefault: false,
      updatedAt: new Date(nowMs).toISOString(),
      syncError: false,
    });
    // Nothing will sync, so what's seeded is the whole history. Recaps wait for this.
    await tx.setMetadata({ firstSyncDone: true });
    if (ownSeed) return ownSeed(tx, PREVIEW_USER_ID, nowMs);
    if (new URLSearchParams(window.location.search).get("friends") !== "none")
      await seedFakeFriends(tx, PREVIEW_USER_ID, nowMs, true);
    await seedPreviewRoutines(tx, PREVIEW_USER_ID, nowMs);
    if (mode === "active") {
      await seedPreviewActiveWorkout(tx, PREVIEW_USER_ID, nowMs);
    }
  });

  return {
    session,
    createSyncLoop: () => createOfflineSyncLoop(local, PREVIEW_USER_ID),
  };
}
