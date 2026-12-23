import {
  createLocalWriter,
  createRoutine,
  createRoutineFolder,
  LIBRARY_EXERCISES,
  SyncEngine,
  type SyncStoreTx,
  type SyncTransport,
  type Uuid,
} from "@lite/core";
import type { Session } from "@/account/client";
import { seedFakeFriends } from "@/friends/dev-seed";
import type { SyncLoop } from "@/sync/sync-loop";
import type { LocalDb } from "./app-store";
import type { PreviewBootstrap } from "./preview-bootstrap";

export const PREVIEW_USER_ID: Uuid = "00000000-0000-7000-8000-000000000001";
const PREVIEW_DEVICE_ID: Uuid = "00000000-0000-7000-8000-000000000002";
const PREVIEW_WORKOUT_ID: Uuid = "00000000-0000-7000-8000-00000000e001";
const PREVIEW_BENCH_ENTRY_ID: Uuid = "00000000-0000-7000-8000-00000000e002";
const PREVIEW_ROW_ENTRY_ID: Uuid = "00000000-0000-7000-8000-00000000e003";
const previewSetId = (n: number): Uuid =>
  `00000000-0000-7000-8000-00000000e1${n.toString(16).padStart(2, "0")}`;

/** "alone" is a new account: no friends, workouts or routines. */
type PreviewMode = "active" | "idle" | "alone";

function readPreviewMode(): PreviewMode | null {
  if (!__DEV__) return null;
  if (typeof window !== "undefined") {
    const param = new URLSearchParams(window.location.search)
      .get("preview")
      ?.trim()
      .toLowerCase();
    if (param === "0" || param === "false") return null;
    if (param === "idle" || param === "alone") return param;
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

async function seedPreviewActiveWorkout(
  tx: SyncStoreTx,
  ownerId: Uuid,
  nowMs: number,
): Promise<void> {
  const ago = (min: number) => new Date(nowMs - min * 60_000).toISOString();
  const bench = exerciseId("Barbell Bench Press - Medium Grip");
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
    syncError: false,
  });

  await tx.upsertSet({
    id: previewSetId(1),
    ownerId,
    workoutId: PREVIEW_WORKOUT_ID,
    entryId: PREVIEW_BENCH_ENTRY_ID,
    position: 0,
    type: "normal",
    weightG: 70_000,
    reps: 8,
    durationS: null,
    distanceM: null,
    rpe: 7,
    completedAt: ago(5),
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
    prKinds: [],
    syncError: false,
  });
}

/** A folder of three routines and one outside it, so the routine screens have something to show. */
async function seedPreviewRoutines(
  tx: SyncStoreTx,
  local: LocalDb,
  ownerId: Uuid,
): Promise<void> {
  const writer = createLocalWriter({ ownerId, generateId: local.newId });
  const folderId = local.newId();
  await createRoutineFolder(tx, writer, local.db, {
    ownerId,
    folderId,
    name: "Gym",
  });
  const lift = (
    name: string,
    sets: readonly (readonly [number | null, number])[],
  ) => ({
    exerciseId: exerciseId(name),
    supersetGroup: null,
    restSeconds: null,
    notes: null,
    sets: sets.map(([kg, reps], i) => ({
      type: i === 0 && sets.length > 3 ? "warmup" : "normal",
      weightG: kg === null ? null : kg * 1000,
      reps,
      durationS: null,
      distanceM: null,
    })),
  });
  const plans = [
    {
      name: "Push",
      folderId,
      notes: "Slow on the way down",
      exercises: [
        lift("Barbell Bench Press - Medium Grip", [
          [40, 10],
          [70, 8],
          [70, 8],
          [70, 8],
        ]),
        lift("Standing Military Press", [
          [40, 8],
          [40, 8],
          [40, 8],
        ]),
        lift("Side Lateral Raise", [
          [10, 15],
          [10, 15],
        ]),
        lift("Triceps Pushdown", [
          [25, 12],
          [25, 12],
        ]),
      ],
    },
    {
      name: "Pull",
      folderId,
      notes: null,
      exercises: [
        lift("Barbell Deadlift", [
          [60, 5],
          [120, 5],
          [120, 5],
          [120, 5],
        ]),
        lift("Bent Over Barbell Row", [
          [60, 8],
          [60, 8],
          [60, 8],
        ]),
        lift("Barbell Curl", [
          [30, 10],
          [30, 10],
        ]),
      ],
    },
    {
      name: "Legs",
      folderId,
      notes: null,
      exercises: [
        lift("Barbell Squat", [
          [60, 8],
          [100, 5],
          [100, 5],
          [100, 5],
        ]),
        lift("Romanian Deadlift", [
          [80, 8],
          [80, 8],
        ]),
      ],
    },
    {
      name: "Hotel room",
      folderId: null,
      notes: null,
      exercises: [
        lift("Pushups", [
          [null, 20],
          [null, 20],
          [null, 20],
        ]),
      ],
    },
  ];
  for (const plan of plans)
    await createRoutine(tx, writer, local.db, {
      ownerId,
      routineId: local.newId(),
      ...plan,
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
    trigger() {},
    setForeground() {},
    stop() {
      engine.stop();
    },
  };
}

/**
 * Dev-only web preview bootstrap. Opt in with `?preview=1` (or `?preview=idle`,
 * or `?preview=alone` for an account with nothing in it)
 * or `EXPO_PUBLIC_WEB_PREVIEW=1` to skip onboarding with seeded sample data.
 */
export async function bootstrapWebPreview(
  local: LocalDb,
): Promise<PreviewBootstrap | null> {
  const mode = readPreviewMode();
  if (!mode) return null;

  await seedPreview(local, mode);
  return previewSession(local);
}

/** Fills the database for `mode`, all of it or nothing. */
export async function seedPreview(
  local: LocalDb,
  mode: PreviewMode,
): Promise<void> {
  const nowMs = Date.now();
  await local.store.transaction(async (tx) => {
    await tx.upsertProfile({
      id: PREVIEW_USER_ID,
      displayName: "You",
      weightUnit: "kg",
      updatedAt: new Date(nowMs).toISOString(),
      syncError: false,
    });
    if (mode === "alone") return;
    await seedFakeFriends(tx, PREVIEW_USER_ID, nowMs);
    await seedPreviewRoutines(tx, local, PREVIEW_USER_ID);
    if (mode === "active") {
      await seedPreviewActiveWorkout(tx, PREVIEW_USER_ID, nowMs);
    }
  });
}

/** The made-up account, with a sync loop that never touches the network. */
export function previewSession(local: LocalDb): PreviewBootstrap {
  const session: Session = {
    serverUrl: "https://preview.local",
    user: {
      id: PREVIEW_USER_ID,
      username: "you",
      createdAt: new Date(Date.now() - 90 * 24 * 60 * 60_000).toISOString(),
    },
    deviceId: PREVIEW_DEVICE_ID,
    token: "web-preview-token",
  };
  return {
    session,
    createSyncLoop: () => createOfflineSyncLoop(local, PREVIEW_USER_ID),
  };
}
