import { reactionId } from "../protocol/ids.ts";
import type { Uuid } from "../protocol/types.ts";
import type { LocalWriter, SyncStoreTx } from "./store.ts";

export interface ToggleReactionParams {
  ownerId: Uuid;
  targetOwnerId: Uuid;
  workoutId: Uuid;
  setId: Uuid;
}

export interface ToggleReactionResult {
  id: Uuid;
  reacted: boolean;
}

/**
 * Toggles the current user's reaction on a friend's set in one transaction:
 * creates the deterministic reaction row if absent, un-removes it if removed,
 * or marks it removed if currently active.
 */
export async function toggleReaction(
  tx: SyncStoreTx,
  writer: LocalWriter,
  params: ToggleReactionParams,
): Promise<ToggleReactionResult> {
  const { ownerId, targetOwnerId, workoutId, setId } = params;
  if (ownerId.toLowerCase() === targetOwnerId.toLowerCase()) {
    throw new Error("Cannot react to your own set");
  }

  const id = reactionId(ownerId, setId);
  const existing = await tx.getReaction(id);

  if (!existing) {
    await writer.createReaction(
      tx,
      id,
      { workoutId, setId, removed: false },
      targetOwnerId,
    );
    return { id, reacted: true };
  }

  if (existing.removed) {
    await writer.patchReaction(tx, id, { removed: false });
    return { id, reacted: true };
  }

  await writer.patchReaction(tx, id, { removed: true });
  return { id, reacted: false };
}
