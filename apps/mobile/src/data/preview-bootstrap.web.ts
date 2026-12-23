import {
  LIBRARY_EXERCISES,
  SyncEngine,
  type SyncStoreTx,
  type SyncTransport,
  type Uuid,
  type Weekday,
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

/** `&lift=` starts the preview workout with another exercise, and `&friends=none` has no friends. */
const previewParam = (name: string): string | null =>
  typeof window === "undefined"
    ? null
    : new URLSearchParams(window.location.search).get(name);

const LIFTS: Record<
  string,
  { name: string; weightG: number | null; reps: number | null; s?: number }
> = {
  bench: {
    name: "Barbell Bench Press - Medium Grip",
    weightG: 70_000,
    reps: 8,
  },
  squat: { name: "Barbell Squat", weightG: 100_000, reps: 5 },
  press: { name: "Dumbbell Shoulder Press", weightG: 22_000, reps: 10 },
  curl: { name: "Dumbbell Bicep Curl", weightG: 14_000, reps: 12 },
  ez: { name: "EZ-Bar Curl", weightG: 30_000, reps: 10 },
  swing: { name: "One-Arm Kettlebell Swings", weightG: 24_000, reps: 12 },
  pulldown: { name: "Wide-Grip Lat Pulldown", weightG: 55_000, reps: 10 },
  plank: { name: "Plank", weightG: null, reps: null, s: 60 },
};

async function seedPreviewActiveWorkout(
  tx: SyncStoreTx,
  ownerId: Uuid,
  nowMs: number,
): Promise<void> {
  const ago = (min: number) => new Date(nowMs - min * 60_000).toISOString();
  const lift = LIFTS[previewParam("lift") ?? "bench"] ?? LIFTS.bench;
  if (!lift) return;
  const bench = exerciseId(lift.name);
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
    weightG: lift.weightG,
    reps: lift.reps,
    durationS: lift.s ?? null,
    distanceM: null,
    rpe: lift.s ? null : 7,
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
    ["Travel", null, [], ["Dumbbell Bench Press"]],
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
      notes: null,
      exercises: exercises.map((e) => ({
        exerciseId: exerciseId(e),
        supersetGroup: null,
        restSeconds: null,
        notes: null,
        sets: [1, 2, 3].map(() => ({
          type: "normal",
          weightG: e === "Plank" ? null : 60_000,
          reps: e === "Plank" ? null : 8,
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
    trigger() {},
    setForeground() {},
    stop() {
      engine.stop();
    },
  };
}

/** Made-up replies to the invite calls, so adding a friend can be looked at without a server. */
function answerInvites() {
  const real = globalThis.fetch;
  const theo = {
    userId: "00000000-0000-7000-8000-00000000f008",
    displayName: "Theo",
  };
  const expiresAt = new Date(Date.now() + 7 * 86_400_000).toISOString();
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    if (!url.startsWith("https://preview.local/")) return real(input, init);
    const path = new URL(url).pathname;
    const body = path.endsWith("/server-invites")
      ? { code: "K7QM-3FXD-9RTW", expiresAt }
      : path.endsWith("/accept")
        ? { friend: theo }
        : path.endsWith("/invites")
          ? {
              token: "m".repeat(43),
              url: `https://preview.local/i/${"m".repeat(43)}`,
              expiresAt,
            }
          : path.includes("/invites/")
            ? { inviter: theo }
            : null;
    return new Response(JSON.stringify(body ?? {}), {
      status: body ? 200 : 404,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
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

  answerInvites();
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
    await seedFakeFriends(tx, PREVIEW_USER_ID, nowMs, true);
    if (previewParam("friends") === "none") {
      const { owners } = await tx.getMetadata();
      await tx.setMetadata({ owners: owners.filter((o) => o.self) });
    }
    // Nothing will sync, so what's seeded is the whole history. Recaps wait for this.
    await tx.setMetadata({ firstSyncDone: true });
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
