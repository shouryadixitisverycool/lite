import { reactionId, workoutReactionId } from "../protocol/ids.ts";
import {
  DEFAULT_REACTION_EMOJI,
  type ReactionEmoji,
} from "../protocol/reactions.ts";
import type { OpenString, Uuid } from "../protocol/types.ts";
import type { LocalWriter, SyncStoreTx } from "./store.ts";

export interface ToggleReactionParams {
  ownerId: Uuid;
  targetOwnerId: Uuid;
  workoutId: Uuid;
  /** Leave out to react to the whole workout. */
  setId?: Uuid | null | undefined;
  /** Defaults to the clap. */
  emoji?: ReactionEmoji | undefined;
}

export interface ToggleReactionResult {
  id: Uuid;
  reacted: boolean;
  /** The reaction's emoji now, or the last one if it was removed. */
  emoji: OpenString<ReactionEmoji>;
}

/**
 * Taps an emoji on a friend's workout or set, in one transaction. Without a
 * reaction of yours there it adds one, with the same emoji it removes it, and
 * with another emoji it switches. Called without an emoji it adds a clap or
 * removes whatever is there.
 */
export async function toggleReaction(
  tx: SyncStoreTx,
  writer: LocalWriter,
  params: ToggleReactionParams,
): Promise<ToggleReactionResult> {
  const { ownerId, targetOwnerId, workoutId } = params;
  const setId = params.setId ?? null;
  if (ownerId.toLowerCase() === targetOwnerId.toLowerCase()) {
    throw new Error("Cannot react to your own workout");
  }

  const id =
    setId === null
      ? workoutReactionId(ownerId, workoutId)
      : reactionId(ownerId, setId);
  const emoji = params.emoji ?? DEFAULT_REACTION_EMOJI;
  const existing = await tx.getReaction(id);

  if (!existing) {
    await writer.createReaction(
      tx,
      id,
      {
        workoutId,
        ...(setId === null ? {} : { setId }),
        emoji,
        removed: false,
      },
      targetOwnerId,
    );
    return { id, reacted: true, emoji };
  }

  if (existing.removed) {
    await writer.patchReaction(tx, id, { emoji, removed: false });
    return { id, reacted: true, emoji };
  }

  if (params.emoji !== undefined && params.emoji !== existing.emoji) {
    await writer.patchReaction(tx, id, { emoji });
    return { id, reacted: true, emoji };
  }

  // Only `removed`: the server accepts that whatever happened to the workout.
  await writer.patchReaction(tx, id, { removed: true });
  return { id, reacted: false, emoji: existing.emoji };
}
