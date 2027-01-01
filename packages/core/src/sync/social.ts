import { INBOX_ALL, uuidv7 } from "../protocol/ids.ts";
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
 * It's sent even if this phone already shows the workout that way. Another
 * phone, or a default this one hasn't heard of, may have changed it since.
 */
export async function setWorkoutPrivate(
  tx: SyncStoreTx,
  writer: LocalWriter,
  workoutId: Uuid,
  isPrivate: boolean,
): Promise<void> {
  await writer.patchWorkout(tx, workoutId, { private: isPrivate });
}

/**
 * Marks reactions and comments on your workouts up to `upToMs` as read, on all
 * your phones. Pass `newestMs` from `readIncomingActivity`, so one that arrives
 * while the list is open stays unread. It moves the mark for every notification,
 * so answers and new friends from before that count as read too. Only for the
 * list from before the notification center.
 *
 * Halfway through a pull it does nothing. The pages still to come can have
 * older things that nobody has seen.
 */
export async function markActivitySeen(
  tx: SyncStoreTx,
  writer: LocalWriter,
  upToMs: number,
): Promise<void> {
  if ((await tx.getMetadata()).pullUnfinished) return;
  await writer.setInboxMark(tx, INBOX_ALL, { seenMs: upToMs });
}

/** Marks the whole notification list as read. Pass `newestMs` from `readInbox`. */
export const markInboxSeen = markActivitySeen;

/**
 * Swipes one notification away on all your phones. Something newer under the
 * same key brings it back. There's no undo, so offer that before calling this.
 */
export async function clearInboxItem(
  tx: SyncStoreTx,
  writer: LocalWriter,
  item: { key: string; atMs: number },
): Promise<void> {
  await writer.setInboxMark(tx, item.key, { clearedMs: item.atMs });
}
