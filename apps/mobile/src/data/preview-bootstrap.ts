import type { SyncStoreTx } from "@lite/core";
import type { Session } from "@/account/client";
import { seedFakeFriends } from "@/friends/dev-seed";
import type { SyncLoop } from "@/sync/sync-loop";
import type { LocalDb } from "./app-store";
import {
  createOfflineSyncLoop,
  PREVIEW_USER_ID,
  previewSession,
} from "./preview-bootstrap.web";
import { seedPreviewRoutines, seedPreviewYears } from "./preview-seed.web";

export interface PreviewBootstrap {
  session: Session;
  createSyncLoop(): SyncLoop;
}

/** The same transaction, but rows of your own are left as they are. */
const friendsOnly = (tx: SyncStoreTx): SyncStoreTx =>
  new Proxy(tx, {
    get(target, key) {
      const value: unknown = Reflect.get(target, key);
      if (typeof value !== "function") return value;
      const call = value.bind(target);
      if (!String(key).startsWith("upsert")) return call;
      return async (row: { ownerId?: string }) =>
        row.ownerId === PREVIEW_USER_ID ? undefined : call(row);
    },
  });

/**
 * The try-out build is always signed in to a made-up account. The first launch
 * fills it. Later ones only move your friends' workouts up to now, so somebody
 * is always training and what you did stays.
 */
export async function bootstrapWebPreview(
  local: LocalDb,
): Promise<PreviewBootstrap | null> {
  const nowMs = Date.now();
  const { firstSyncDone } = await local.store.transaction((tx) =>
    tx.getMetadata(),
  );
  await local.store.transaction(async (tx) => {
    if (firstSyncDone)
      return seedFakeFriends(friendsOnly(tx), PREVIEW_USER_ID, nowMs);
    await tx.upsertProfile({
      id: PREVIEW_USER_ID,
      displayName: "You",
      weightUnit: "kg",
      updatedAt: new Date(nowMs).toISOString(),
      syncError: false,
    });
    await seedFakeFriends(tx, PREVIEW_USER_ID, nowMs);
    await seedPreviewYears(tx, PREVIEW_USER_ID, nowMs, 2);
    await seedPreviewRoutines(tx, PREVIEW_USER_ID);
    // Last, so a launch that dies half way starts over.
    await tx.setMetadata({ firstSyncDone: true });
  });
  return {
    session: previewSession(nowMs),
    createSyncLoop: () => createOfflineSyncLoop(local, PREVIEW_USER_ID),
  };
}
