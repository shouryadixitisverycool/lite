import type { Session } from "@/account/client";
import { LIVE_WORKOUT_ID, seedFakeFriends } from "@/friends/dev-seed";
import type { SyncLoop } from "@/sync/sync-loop";
import type { LocalDb } from "./app-store";
import {
  PREVIEW_USER_ID,
  previewSession,
  seedPreview,
} from "./preview-bootstrap.web";

export interface PreviewBootstrap {
  session: Session;
  createSyncLoop(): SyncLoop;
}

/** A friend's workout stops counting as live after 3 hours, so start it again before that. */
const LIVE_FOR_MS = 2 * 60 * 60_000;

/** Puts Mira back in the middle of a workout when the last one has gone quiet. */
async function keepSomeoneTraining(local: LocalDb): Promise<void> {
  const nowMs = Date.now();
  const live = await local.store.read((db) =>
    db.get<{ started_at: string }>(
      "SELECT started_at FROM workouts WHERE id = ?",
      [LIVE_WORKOUT_ID],
    ),
  );
  const age = nowMs - Date.parse(live?.started_at ?? "");
  if (age >= 0 && age < LIVE_FOR_MS) return;
  await local.store.transaction((tx) =>
    seedFakeFriends(tx, PREVIEW_USER_ID, nowMs, true),
  );
}

/**
 * The try-out app always runs on the made-up account. The first launch fills
 * the database and later ones keep whatever you logged. The app has no internet
 * permission, and `fetch` is refused here first because Android's own refusal
 * would crash the app.
 */
export async function bootstrapWebPreview(
  local: LocalDb,
): Promise<PreviewBootstrap | null> {
  globalThis.fetch = () =>
    Promise.reject(new TypeError("The try-out app is offline"));
  const seeded = await local.store.read((db) =>
    db.get("SELECT 1 FROM profiles WHERE id = ?", [PREVIEW_USER_ID]),
  );
  if (!seeded) await seedPreview(local, "idle");
  await keepSomeoneTraining(local);

  const { session, createSyncLoop } = previewSession(local);
  return {
    session,
    createSyncLoop: () => ({
      ...createSyncLoop(),
      setForeground(active) {
        if (active) void keepSomeoneTraining(local).catch(() => {});
      },
    }),
  };
}
