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

const PREVIEW_USER_ID: Uuid = "00000000-0000-7000-8000-000000000001";
const PREVIEW_DEVICE_ID: Uuid = "00000000-0000-7000-8000-000000000002";
const PREVIEW_WORKOUT_ID: Uuid = "00000000-0000-7000-8000-00000000e001";
const PREVIEW_BENCH_ENTRY_ID: Uuid = "00000000-0000-7000-8000-00000000e002";
const PREVIEW_ROW_ENTRY_ID: Uuid = "00000000-0000-7000-8000-00000000e003";
const previewSetId = (n: number): Uuid =>
  `00000000-0000-7000-8000-00000000e1${n.toString(16).padStart(2, "0")}`;

type PreviewMode = "active" | "idle" | null;

function readPreviewMode(): PreviewMode {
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

  // One of each kind of equipment, so every loading control shows up.
  const more = [
    exerciseId("Side Lateral Raise"),
    exerciseId("Triceps Pushdown"),
  ];
  for (const [i, exercise] of more.entries()) {
    const entryId: Uuid = `00000000-0000-7000-8000-00000000e2${i}0`;
    await tx.upsertEntry({
      id: entryId,
      ownerId,
      workoutId: PREVIEW_WORKOUT_ID,
      exerciseId: exercise,
      position: 2 + i,
      supersetGroup: null,
      restSeconds: 60,
      notes: null,
      syncError: false,
    });
    for (const position of [0, 1])
      await tx.upsertSet({
        id: previewSetId(0x20 + i * 2 + position),
        ownerId,
        workoutId: PREVIEW_WORKOUT_ID,
        entryId,
        position,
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
}

/** A folder and three routines, so the rack has something on it. */
async function seedPreviewRoutines(
  local: LocalDb,
  ownerId: Uuid,
): Promise<void> {
  const writer = createLocalWriter({ ownerId, generateId: local.newId });
  const folderId = local.newId();
  const plan = (name: string, sets: [number, number][]) => ({
    exerciseId: exerciseId(name),
    supersetGroup: null,
    restSeconds: null,
    notes: null,
    sets: sets.map(([kg, reps]) => ({
      type: "normal" as const,
      weightG: kg * 1000,
      reps,
      durationS: null,
      distanceM: null,
    })),
  });
  const routines = [
    {
      name: "Push",
      folderId: null,
      exercises: [
        plan("Barbell Bench Press - Medium Grip", [
          [60, 8],
          [80, 5],
          [80, 5],
        ]),
        plan("Standing Military Press", [
          [45, 8],
          [45, 8],
        ]),
        plan("Side Lateral Raise", [
          [12, 15],
          [12, 15],
        ]),
        plan("Triceps Pushdown", [
          [40, 12],
          [40, 12],
        ]),
      ],
    },
    {
      name: "Pull",
      folderId: null,
      exercises: [
        plan("Barbell Deadlift", [
          [120, 5],
          [140, 3],
        ]),
        plan("Bent Over Barbell Row", [
          [65, 8],
          [65, 8],
          [65, 8],
        ]),
        plan("Barbell Curl", [[30, 12]]),
      ],
    },
    {
      name: "Legs",
      folderId,
      exercises: [
        plan("Barbell Squat", [
          [80, 8],
          [100, 5],
          [110, 3],
        ]),
        plan("Romanian Deadlift", [
          [80, 10],
          [80, 10],
        ]),
      ],
    },
  ];
  await local.store.transaction(async (tx) => {
    await createRoutineFolder(tx, writer, local.db, {
      ownerId,
      folderId,
      name: "Winter block",
    });
    for (const r of routines)
      await createRoutine(tx, writer, local.db, {
        ownerId,
        routineId: local.newId(),
        notes: null,
        ...r,
      });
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
 * Dev-only web preview bootstrap. Opt in with `?preview=1` (or `?preview=idle`)
 * or `EXPO_PUBLIC_WEB_PREVIEW=1` to skip onboarding with seeded sample data.
 */
export async function bootstrapWebPreview(
  local: LocalDb,
): Promise<PreviewBootstrap | null> {
  const mode = readPreviewMode();
  if (!mode) return null;

  const nowMs = Date.now();
  const session: Session = {
    serverUrl: "https://preview.local",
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
      updatedAt: new Date(nowMs).toISOString(),
      syncError: false,
    });
    // `&empty` shows every screen before anything has happened.
    if (!new URLSearchParams(window.location.search).has("empty"))
      await seedFakeFriends(tx, PREVIEW_USER_ID, nowMs);
    if (mode === "active") {
      await seedPreviewActiveWorkout(tx, PREVIEW_USER_ID, nowMs);
    }
  });

  if (!new URLSearchParams(window.location.search).has("empty"))
    await seedPreviewRoutines(local, PREVIEW_USER_ID);

  return {
    session,
    createSyncLoop: () => createOfflineSyncLoop(local, PREVIEW_USER_ID),
  };
}
