import { uuidv7 } from "../protocol/ids.ts";
import type { Uuid } from "../protocol/types.ts";
import type { LocalWriter, SyncStoreTx } from "./store.ts";

export interface AddCommentParams {
  workoutId: Uuid;
  /** Plain text. Space around it is trimmed. At most `MAX_COMMENT_LENGTH` characters. */
  text: string;
  /** Defaults to a new UUIDv7. */
  id?: Uuid | undefined;
}

/**
 * Comments on a workout, yours or a friend's. Works offline. Throws if the text
 * is blank or too long, or if the workout is private or not on this phone.
 *
 * If the server refuses it later, the comment disappears and the engine emits
 * `commentNotPosted` with the text.
 */
export async function addComment(
  tx: SyncStoreTx,
  writer: LocalWriter,
  params: AddCommentParams,
): Promise<{ id: Uuid }> {
  const id = params.id ?? uuidv7();
  await writer.createComment(tx, id, {
    workoutId: params.workoutId,
    text: params.text.trim(),
  });
  return { id };
}

/** Deletes your own comment, or anyone's on your workout. There's no undo. */
export async function deleteComment(
  tx: SyncStoreTx,
  writer: LocalWriter,
  id: Uuid,
): Promise<void> {
  await writer.deleteRow(tx, "comment", id);
}

/**
 * Hides one of your workouts from friends, or shows it again. Hiding is sent
 * before anything else waiting to sync. To start a workout hidden, pass
 * `private: true` when creating it instead.
 *
 * Sharing is sent even if this phone already shows the workout as shared. The
 * server may have hidden it because of a default this phone hasn't heard of.
 */
export async function setWorkoutPrivate(
  tx: SyncStoreTx,
  writer: LocalWriter,
  workoutId: Uuid,
  isPrivate: boolean,
): Promise<void> {
  const workout = await tx.getWorkout(workoutId);
  if (isPrivate && workout?.private) return;
  await writer.patchWorkout(tx, workoutId, { private: isPrivate });
}

/**
 * Marks reactions and comments on your workouts up to `upToMs` as read. Pass
 * `newestMs` from `readIncomingActivity`, so one that arrives while the list is
 * open stays unread.
 */
export async function markActivitySeen(
  tx: SyncStoreTx,
  upToMs: number,
): Promise<void> {
  const { activitySeenMs } = await tx.getMetadata();
  if (activitySeenMs === null || upToMs > activitySeenMs) {
    await tx.setMetadata({ activitySeenMs: upToMs });
  }
}
