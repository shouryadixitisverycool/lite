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
import type { Session } from "../account/client";
import type { SyncLoop } from "../sync/sync-loop";
import type { LocalDb } from "./app-store";

// Made-up data shared by the web preview and the try-out app.

export const PREVIEW_USER_ID: Uuid = "00000000-0000-7000-8000-000000000001";
const PREVIEW_DEVICE_ID: Uuid = "00000000-0000-7000-8000-000000000002";
export const PREVIEW_TOKEN = "web-preview-token";

export const previewSession = (serverUrl: string, nowMs: number): Session => ({
  serverUrl,
  user: {
    id: PREVIEW_USER_ID,
    username: "you",
    createdAt: new Date(nowMs - 90 * 24 * 60 * 60_000).toISOString(),
  },
  deviceId: PREVIEW_DEVICE_ID,
  token: PREVIEW_TOKEN,
});

export const exerciseId = (name: string): Uuid => {
  const found = LIBRARY_EXERCISES.find((e) => e.name === name);
  if (!found) throw new Error(`exercise library has no ${name}`);
  return found.id;
};

/** A folder and three routines, so the rack has something on it. */
export async function seedPreviewRoutines(
  tx: SyncStoreTx,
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
}

const offlineTransport: SyncTransport = {
  async getMeta() {
    throw new Error("this preview is offline");
  },
  async push() {
    throw new Error("this preview is offline");
  },
  async pull() {
    throw new Error("this preview is offline");
  },
};

export function createOfflineSyncLoop(local: LocalDb, ownerId: Uuid): SyncLoop {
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
