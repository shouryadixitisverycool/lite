import type {
  RoutineExerciseTemplate,
  RoutineRightSide,
  Timestamp,
  Uuid,
  Weekday,
} from "../protocol/types.ts";
import { groupSets } from "../workout/drops.ts";
import { compareByPosition } from "../workout/order.ts";
import type { SqlDatabase } from "./driver.ts";
import { routineCodec, routineFolderCodec, selectSql } from "./rows.ts";

export interface ReadRoutinesOptions {
  ownerId: Uuid;
}

export interface RoutineFolderView {
  id: Uuid;
  name: string;
  position: number;
  updatedAt: Timestamp | null;
  routineCount: number;
  syncError: boolean;
}

export interface RoutineSummary {
  id: Uuid;
  name: string;
  folderId: Uuid | null;
  position: number;
  notes: string | null;
  updatedAt: Timestamp | null;
  exerciseCount: number;
  setCount: number;
  /** Ordered unique exercise IDs (first-appearance order) for preview rendering. */
  exerciseIds: Uuid[];
  /** Ascending. Empty means unscheduled. */
  weekdays: Weekday[];
  syncError: boolean;
}

export interface ReadRoutinesResult {
  folders: RoutineFolderView[];
  routines: RoutineSummary[];
}

export interface ReadRoutineOptions {
  ownerId: Uuid;
  routineId: Uuid;
}

export interface RoutineDetail {
  id: Uuid;
  name: string;
  folderId: Uuid | null;
  position: number;
  notes: string | null;
  updatedAt: Timestamp | null;
  exercises: RoutineExerciseTemplate[];
  /** Ascending. Empty means unscheduled. */
  weekdays: Weekday[];
  rightSides: RoutineRightSide[];
  syncError: boolean;
}

const SELECT_FOLDERS_BY_OWNER_SQL = `${selectSql(routineFolderCodec)} INDEXED BY routine_folders_owner WHERE owner_id = ?`;

const SELECT_ROUTINES_BY_OWNER_SQL = `${selectSql(routineCodec)} INDEXED BY routines_owner WHERE owner_id = ?`;

// Unary `+` on `owner_id` forces the PRIMARY KEY lookup on `id` rather than
// the non-unique `owner_id` index regardless of table statistics.
const SELECT_ROUTINE_BY_ID_SQL = `${selectSql(routineCodec)} WHERE id = ? AND +owner_id = ?`;

const SELECT_FOLDER_EXISTS_SQL =
  "SELECT id FROM routine_folders WHERE id = ? AND +owner_id = ?";

function summarizeExercises(exercises: readonly RoutineExerciseTemplate[]): {
  exerciseCount: number;
  setCount: number;
  exerciseIds: Uuid[];
} {
  let setCount = 0;
  const seen = new Set<Uuid>();
  const exerciseIds: Uuid[] = [];
  for (const exercise of exercises) {
    setCount += groupSets(exercise.sets).length;
    if (!seen.has(exercise.exerciseId)) {
      seen.add(exercise.exerciseId);
      exerciseIds.push(exercise.exerciseId);
    }
  }
  return {
    exerciseCount: exercises.length,
    setCount,
    exerciseIds,
  };
}

/**
 * Reads an owner's routine folders and routine summaries via the
 * `routine_folders_owner` and `routines_owner` indexes, each ordered by
 * `position ASC, id ASC`.
 *
 * Per `docs/sync/data-model.md`, a routine pointing at a missing or deleted
 * folder is normalized to `folderId: null` so it surfaces as unfiled.
 */
export async function readRoutines(
  db: SqlDatabase,
  options: ReadRoutinesOptions,
): Promise<ReadRoutinesResult> {
  const { ownerId } = options;
  const [folderRows, routineRows] = await Promise.all([
    db.all(SELECT_FOLDERS_BY_OWNER_SQL, [ownerId]),
    db.all(SELECT_ROUTINES_BY_OWNER_SQL, [ownerId]),
  ]);

  const storedFolders = folderRows
    .map(routineFolderCodec.decode)
    .sort(compareByPosition);
  const storedRoutines = routineRows
    .map(routineCodec.decode)
    .sort(compareByPosition);

  const folderIds = new Set<Uuid>(storedFolders.map((f) => f.id));
  const routineCountByFolder = new Map<Uuid, number>();

  const routines: RoutineSummary[] = storedRoutines.map((routine) => {
    const folderId =
      routine.folderId !== null && folderIds.has(routine.folderId)
        ? routine.folderId
        : null;
    if (folderId !== null) {
      routineCountByFolder.set(
        folderId,
        (routineCountByFolder.get(folderId) ?? 0) + 1,
      );
    }
    const { exerciseCount, setCount, exerciseIds } = summarizeExercises(
      routine.exercises,
    );
    return {
      id: routine.id,
      name: routine.name,
      folderId,
      position: routine.position,
      notes: routine.notes,
      updatedAt: routine.updatedAt,
      exerciseCount,
      setCount,
      exerciseIds,
      weekdays: routine.weekdays,
      syncError: routine.syncError,
    };
  });

  const folders: RoutineFolderView[] = storedFolders.map((folder) => ({
    id: folder.id,
    name: folder.name,
    position: folder.position,
    updatedAt: folder.updatedAt,
    routineCount: routineCountByFolder.get(folder.id) ?? 0,
    syncError: folder.syncError,
  }));

  return { folders, routines };
}

/**
 * Reads a single routine owned by `ownerId` with its parsed `exercises`, or
 * `null` if not found or owned by another user.
 *
 * If the routine references a deleted/missing folder, `folderId` is returned
 * as `null` to stay consistent with {@link readRoutines}.
 */
export async function readRoutine(
  db: SqlDatabase,
  options: ReadRoutineOptions,
): Promise<RoutineDetail | null> {
  const { ownerId, routineId } = options;
  const row = await db.get(SELECT_ROUTINE_BY_ID_SQL, [routineId, ownerId]);
  if (!row) {
    return null;
  }

  const stored = routineCodec.decode(row);
  let folderId = stored.folderId;
  if (folderId !== null) {
    const folderRow = await db.get(SELECT_FOLDER_EXISTS_SQL, [
      folderId,
      ownerId,
    ]);
    if (!folderRow) {
      folderId = null;
    }
  }

  return {
    id: stored.id,
    name: stored.name,
    folderId,
    position: stored.position,
    notes: stored.notes,
    updatedAt: stored.updatedAt,
    exercises: stored.exercises,
    weekdays: stored.weekdays,
    rightSides: stored.rightSides,
    syncError: stored.syncError,
  };
}
