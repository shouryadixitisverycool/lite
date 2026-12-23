import type { Session } from "../account/client";
import { seedFakeFriends } from "../friends/dev-seed";
import type { SyncLoop } from "../sync/sync-loop";
import type { LocalDb } from "./app-store";
import {
  createOfflineSyncLoop,
  PREVIEW_USER_ID,
  previewSession,
  seedPreviewRoutines,
} from "./preview-data";

export interface PreviewBootstrap {
  session: Session;
  createSyncLoop(): SyncLoop;
}

// `.invalid` is reserved, so this name can never belong to a real server.
const TRYOUT_SERVER = "https://demo.invalid";

// React Native has no Response.json().
const reply = (body: object) => new Response(JSON.stringify(body));

/**
 * The try-out app never reaches a server. Its made-up rows would otherwise be
 * pushed to a real account signed in here. The Android build has no internet
 * permission either, and a request without it can crash, so none may start.
 * New invites get a made-up answer, so the tag has something to show.
 */
export function closeNetwork() {
  const open = globalThis.fetch;
  globalThis.fetch = (async (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    if (!/^https?:/i.test(url)) return open(input, init);
    const expiresAt = new Date(Date.now() + 7 * 86_400_000).toISOString();
    if (init?.method === "POST" && url === `${TRYOUT_SERVER}/v1/invites`) {
      const token = "made-up-invite-for-the-try-out-app";
      return reply({
        token,
        url: `${TRYOUT_SERVER}/i/${token}`,
        expiresAt,
      });
    }
    if (init?.method === "POST" && url === `${TRYOUT_SERVER}/v1/server-invites`)
      return reply({ code: "MADE0-UP000-C0DE0-00000", expiresAt });
    throw new TypeError("The try-out app is offline");
  }) as typeof fetch;
}

closeNetwork();

/** Opens the try-out app signed in, with made-up data written on the first launch only. */
export async function bootstrapWebPreview(
  local: LocalDb,
): Promise<PreviewBootstrap | null> {
  const nowMs = Date.now();
  await local.store.transaction(async (tx) => {
    const seeded = await local.db.get("SELECT 1 FROM profiles WHERE id = ?", [
      PREVIEW_USER_ID,
    ]);
    if (seeded) return;
    await tx.upsertProfile({
      id: PREVIEW_USER_ID,
      displayName: "You",
      weightUnit: "kg",
      updatedAt: new Date(nowMs).toISOString(),
      syncError: false,
    });
    await seedFakeFriends(tx, PREVIEW_USER_ID, nowMs);
    await seedPreviewRoutines(tx, local, PREVIEW_USER_ID);
    // The Hevy import waits for the first sync.
    await tx.setMetadata({ firstSyncDone: true });
  });
  return {
    session: previewSession(TRYOUT_SERVER, nowMs),
    createSyncLoop: () => createOfflineSyncLoop(local, PREVIEW_USER_ID),
  };
}
