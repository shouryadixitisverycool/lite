import type { SyncStoreTx, Uuid } from "@lite/core";
import { seedFakeFriends } from "@/friends/dev-seed";
import type { LocalDb } from "./app-store";
import type { PreviewBootstrap } from "./preview-bootstrap";
import {
  createOfflineSyncLoop,
  exerciseId,
  PREVIEW_USER_ID,
  previewSession,
  seedPreviewRoutines,
} from "./preview-data";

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
  const session = previewSession("https://preview.local", nowMs);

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
    await local.store.transaction((tx) =>
      seedPreviewRoutines(tx, local, PREVIEW_USER_ID),
    );

  return {
    session,
    createSyncLoop: () => createOfflineSyncLoop(local, PREVIEW_USER_ID),
  };
}
