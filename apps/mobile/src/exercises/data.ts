import {
  type DoneAs,
  type LocalWriter,
  readCustomExercises,
  readRecentExerciseIds,
  type SqlDatabase,
  type StoredCustomExercise,
  type SyncStoreTx,
  setExerciseDoneAs,
  type Uuid,
  updateCustomExercise as updateInCore,
} from "@lite/core";
import type { AppStore } from "@/data/app-store";
import { doneAsFor, hasDoneAs } from "../workout/sides-logic";
import { type CustomExerciseDraft, createFields, patchFields } from "./logic";

/** How many recently logged exercises to read. The picker shows fewer, but search uses them all to rank. */
export const RECENT_LIMIT = 20;

export interface ExerciseCatalogRows {
  /** Every custom exercise the user owns, archived ones too, A to Z. */
  custom: StoredCustomExercise[];
  /** Exercise ids from the newest workouts first, the open one included. */
  recentIds: Uuid[];
}

export async function readExerciseCatalog(
  db: SqlDatabase,
  ownerId: Uuid,
): Promise<ExerciseCatalogRows> {
  const [custom, recentIds] = await Promise.all([
    readCustomExercises(db, ownerId, { includeArchived: true }),
    readRecentExerciseIds(db, ownerId, RECENT_LIMIT),
  ]);
  return { custom, recentIds };
}

/** Creates a custom exercise. Its id is the caller's, so the caller can add it to a workout in the same transaction. */
export async function createCustomExercise(
  { writer, db, ownerId }: Pick<AppStore, "writer" | "db" | "ownerId">,
  tx: SyncStoreTx,
  id: Uuid,
  draft: CustomExerciseDraft,
  name: string,
  /** Null when you didn't pick how you do it. */
  picked: DoneAs | null = null,
): Promise<void> {
  const doneAs = doneAsFor(draft.kind, picked ?? "once");
  await writer.createCustomExercise(tx, id, createFields(draft, name, doneAs));
  if (picked && hasDoneAs(draft.kind))
    await setExerciseDoneAs(tx, writer, db, {
      ownerId,
      exerciseId: id,
      doneAs,
    });
}

/**
 * Saves the changed fields. Does nothing, and queues no op, when nothing
 * changed. `db` is the store's own connection.
 */
export async function updateCustomExercise(
  { writer, db, ownerId }: Pick<AppStore, "writer" | "db" | "ownerId">,
  tx: SyncStoreTx,
  id: Uuid,
  baseline: CustomExerciseDraft,
  draft: CustomExerciseDraft,
  name: string,
): Promise<void> {
  const patch = patchFields(baseline, draft, name);
  if (Object.keys(patch).length === 0) return;
  await updateInCore(tx, writer, db, { ownerId, exerciseId: id, patch });
}

/** Custom exercises are never deleted, only archived (docs/sync/data-model.md). */
export function setCustomExerciseArchived(
  writer: LocalWriter,
  tx: SyncStoreTx,
  id: Uuid,
  archived: boolean,
) {
  return writer.patchCustomExercise(tx, id, { archived });
}
