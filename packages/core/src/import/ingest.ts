import { getLibraryExercise } from "../library/catalog.ts";
import { createUuidv7Generator } from "../protocol/ids.ts";
import type { ExerciseKind, PrKind, Uuid } from "../protocol/types.ts";
import {
  createLocalWriter,
  type LocalWriter,
  type SyncStore,
  type SyncStoreTx,
} from "../sync/store.ts";
import { canBeHelp } from "../workout/old-help.ts";
import {
  customExerciseIdFor,
  customExerciseName,
  type GroupedHevyFile,
  groupHevyRows,
  type HevyWorkoutPlan,
} from "./group.ts";
import { assertTimeZone, toWireTimestamp } from "./time.ts";
import type {
  HevyCsvRow,
  HevyExerciseMapper,
  HevyImportCounts,
  HevyImportProgress,
  HevyImportResult,
  HevyMaybeHelp,
  ImportedSetForPr,
  PrKindsUpdate,
} from "./types.ts";

/**
 * Rows (workouts, entries and sets) per store transaction
 * (docs/sync/import.md, step 5). A chunk holds whole workouts and always at
 * least one. Before rows were written in bulk, a transaction on node:sqlite cost
 * about 3.5 ms plus 75 us per row, so 100 rows held the store for about 11 ms.
 * They cost less now, and a phone is slower.
 */
export const HEVY_IMPORT_MAX_ROWS_PER_TRANSACTION = 100;

export class HevyImportNotReadyError extends Error {
  constructor() {
    super(
      "Hevy import is disabled until the first sync finishes (firstSyncDone is false)",
    );
    this.name = "HevyImportNotReadyError";
  }
}

export interface HevyImportOptions {
  store: SyncStore;
  /** The signed-in user. Any case; IDs use it lowercase and hyphenated. */
  userId: Uuid;
  /** The phone's current IANA time zone, e.g. `"Europe/London"`. */
  timeZone: string;
  mapExercise: HevyExerciseMapper;
  /**
   * `prKinds` for one imported set, against the history so far. Called in
   * `startedAt` order, inside the chunk's transaction, after every earlier
   * set (local, and imported earlier in this run, including the earlier sets
   * of the same workout) is already in `tx`. Same contract as live logging:
   * sets that start later than this one are also in `tx` and must be ignored.
   * So must sets of a different workout with the same `startedAt`: file
   * order is not history. `customExerciseKind` is the stored kind when the
   * custom exercise already exists locally.
   */
  computePrKinds: (
    tx: SyncStoreTx,
    set: ImportedSetForPr,
  ) => readonly PrKind[] | Promise<readonly PrKind[]>;
  /**
   * After the last chunk: the user's existing sets whose `prKinds` should
   * change now that older history exists. The importer patches the ones that
   * really differ. Runs at the end of every run, even one that imported
   * nothing, so a run killed between the last chunk and this pass finishes it
   * on the next try. `earliestImportedStartedAt` is the earliest start of
   * any workout from this file that is on the device now, whether this run
   * or an earlier, interrupted one wrote it. It's `null` only when none is.
   */
  recomputePrKinds: (
    tx: SyncStoreTx,
    context: { earliestImportedStartedAt: string | null },
  ) => readonly PrKindsUpdate[] | Promise<readonly PrKindsUpdate[]>;
  /** Defaults to UUIDv7 op IDs. */
  generateId?: () => Uuid;
  now?: () => number;
  /** Defaults to `HEVY_IMPORT_MAX_ROWS_PER_TRANSACTION`. */
  maxRowsPerTransaction?: number;
  /**
   * Awaited between chunks, and every few hundred rows while grouping, so UI
   * work (a live set write) gets the thread and the store. Defaults to a
   * zero-delay timer.
   */
  yieldToUi?: () => Promise<void>;
}

export interface HevyImportRunOptions {
  /** The import screen's switch. Default `false`. */
  includeAfterFirstLiteWorkout?: boolean;
  /** The added weights in `maybeHelp` were help. Default `false`, as the file says. */
  addedWasHelp?: boolean;
  onProgress?: (progress: HevyImportProgress) => void;
  /** Called after each committed transaction, e.g. to trigger a sync. */
  onChunkCommitted?: () => void;
}

export interface PreparedHevyImport {
  readonly counts: HevyImportCounts;
  /** What to ask about before `run`, by title. Some may need the include switch. */
  readonly maybeHelp: readonly HevyMaybeHelp[];
  readonly file: GroupedHevyFile;
  run(options?: HevyImportRunOptions): Promise<HevyImportResult>;
}

type Classification =
  | "unreadable"
  | "alreadyImported"
  | "deletedBefore"
  | "afterFirstLiteWorkout"
  | "import";

interface LocalSnapshot {
  firstLiteWorkoutStartedAtMs: number | null;
  deletedIds: Set<Uuid>;
  existingIds: Set<Uuid>;
}

export function defaultYieldToUi(): Promise<void> {
  const g = globalThis as unknown as {
    setTimeout?: (cb: () => void, ms: number) => unknown;
  };
  if (typeof g.setTimeout !== "function") return Promise.resolve();
  const setTimeoutFn = g.setTimeout;
  return new Promise((resolve) => {
    setTimeoutFn(resolve, 0);
  });
}

async function assertReady(tx: SyncStoreTx): Promise<void> {
  const meta = await tx.getMetadata();
  if (!meta.firstSyncDone) throw new HevyImportNotReadyError();
}

/**
 * Reads what the skip rules need: the first lite workout's start, workouts
 * the server reported deleted, and which of the file's workouts are already
 * here.
 */
async function readLocalSnapshot(
  tx: SyncStoreTx,
  userId: Uuid,
  file: GroupedHevyFile,
): Promise<LocalSnapshot> {
  const meta = await tx.getMetadata();
  let firstLite: number | null = null;
  for (const w of await tx.listWorkouts(userId)) {
    // Anything not imported counts as logged in lite, including a source a
    // newer app version adds.
    if (w.source === "hevy") continue;
    const ms = Date.parse(w.startedAt);
    if (Number.isFinite(ms) && (firstLite === null || ms < firstLite)) {
      firstLite = ms;
    }
  }
  const existingIds = new Set<Uuid>();
  for (const w of file.workouts) {
    if (w.id !== null && (await tx.getWorkout(w.id)) !== null) {
      existingIds.add(w.id);
    }
  }
  return {
    firstLiteWorkoutStartedAtMs: firstLite,
    deletedIds: new Set(meta.hevyDeletedSkippedIds),
    existingIds,
  };
}

function classify(w: HevyWorkoutPlan, local: LocalSnapshot): Classification {
  if (w.id === null || w.startedAtMs === null) return "unreadable";
  if (local.existingIds.has(w.id)) return "alreadyImported";
  if (local.deletedIds.has(w.id)) return "deletedBefore";
  if (
    local.firstLiteWorkoutStartedAtMs !== null &&
    w.startedAtMs >= local.firstLiteWorkoutStartedAtMs
  ) {
    return "afterFirstLiteWorkout";
  }
  return "import";
}

function countClassifications(
  file: GroupedHevyFile,
  local: LocalSnapshot,
): HevyImportCounts {
  const counts: HevyImportCounts = {
    workoutsInFile: file.workouts.length,
    unreadable: 0,
    alreadyImported: 0,
    deletedBefore: 0,
    afterFirstLiteWorkout: 0,
    toImport: 0,
    toImportIncludingAfterFirstLiteWorkout: 0,
    firstLiteWorkoutStartedAt:
      local.firstLiteWorkoutStartedAtMs === null
        ? null
        : toWireTimestamp(local.firstLiteWorkoutStartedAtMs),
  };
  for (const w of file.workouts) {
    const c = classify(w, local);
    if (c === "import") counts.toImport += 1;
    else counts[c] += 1;
  }
  counts.toImportIncludingAfterFirstLiteWorkout =
    counts.toImport + counts.afterFirstLiteWorkout;
  return counts;
}

/** The exercise a raw title becomes, before the store has a say in a custom one's kind. */
function planExercise(
  rawTitle: string,
  file: GroupedHevyFile,
  userId: Uuid,
  mapExercise: HevyExerciseMapper,
): { id: Uuid; customKind: ExerciseKind | null } {
  const mapped = mapExercise(rawTitle);
  if (mapped !== null) return { id: mapped, customKind: null };
  return {
    id: customExerciseIdFor(userId, rawTitle),
    customKind: file.kindByExerciseTitle.get(rawTitle) ?? "weightReps",
  };
}

const isAssisted = (exercise: {
  id: Uuid;
  customKind: ExerciseKind | null;
}): boolean =>
  (exercise.customKind ?? getLibraryExercise(exercise.id)?.kind) ===
  "assistedBodyweight";

async function readMaybeHelp(
  tx: SyncStoreTx,
  file: GroupedHevyFile,
  local: LocalSnapshot,
  userId: Uuid,
  mapExercise: HevyExerciseMapper,
): Promise<HevyMaybeHelp[]> {
  const assisted = new Map<string, Uuid | null>();
  const found = new Map<string, HevyMaybeHelp & { startedAtMs: number }>();
  for (const w of file.workouts) {
    const c = classify(w, local);
    if (c !== "import" && c !== "afterFirstLiteWorkout") continue;
    const startedAtMs = w.startedAtMs as number;
    const afterFirstLite = c === "afterFirstLiteWorkout";
    for (const e of w.entries) {
      const title = e.rawExerciseTitle;
      let exerciseId = assisted.get(title);
      if (exerciseId === undefined) {
        const planned = planExercise(title, file, userId, mapExercise);
        if (planned.customKind !== null) {
          const existing = await tx.getCustomExercise(planned.id);
          if (existing) planned.customKind = existing.kind as ExerciseKind;
        }
        exerciseId = isAssisted(planned) ? planned.id : null;
        assisted.set(title, exerciseId);
      }
      if (exerciseId === null) continue;
      for (const s of e.sets) {
        if (!canBeHelp(s.weightG)) continue;
        const before = found.get(title);
        const better =
          !before ||
          (before.onlyAfterFirstLiteWorkout === afterFirstLite
            ? startedAtMs >= before.startedAtMs
            : !afterFirstLite);
        if (!better) continue;
        found.set(title, {
          exerciseId,
          title,
          weightG: s.weightG,
          reps: s.reps,
          startedAtMs,
          onlyAfterFirstLiteWorkout: afterFirstLite,
        });
      }
    }
  }
  return [...found.values()]
    .sort((a, b) => (a.title < b.title ? -1 : a.title > b.title ? 1 : 0))
    .map(({ startedAtMs: _, ...exercise }) => exercise);
}

function workoutRowCount(w: HevyWorkoutPlan): number {
  let n = 1 + w.entries.length;
  for (const e of w.entries) n += e.sets.length;
  return n;
}

function samePrKinds(a: readonly string[], b: readonly string[]): boolean {
  const sa = new Set(a);
  const sb = new Set(b);
  return sa.size === sb.size && [...sb].every((k) => sa.has(k));
}

/**
 * Groups the rows and reads the counts for the import screen. Writes
 * nothing. Throws `HevyImportNotReadyError` before the first sync is done.
 */
export async function prepareHevyImport(
  rows: Iterable<HevyCsvRow> | AsyncIterable<HevyCsvRow>,
  options: HevyImportOptions,
): Promise<PreparedHevyImport> {
  assertTimeZone(options.timeZone);
  const userId = options.userId.toLowerCase();
  const store = options.store;
  const file = await groupHevyRows(rows, {
    userId,
    timeZone: options.timeZone,
    yieldToUi: options.yieldToUi ?? defaultYieldToUi,
  });
  const { counts, maybeHelp } = await store.transaction(async (tx) => {
    await assertReady(tx);
    const local = await readLocalSnapshot(tx, userId, file);
    return {
      counts: countClassifications(file, local),
      maybeHelp: await readMaybeHelp(
        tx,
        file,
        local,
        userId,
        options.mapExercise,
      ),
    };
  });

  return {
    counts,
    maybeHelp,
    file,
    run: (runOptions = {}) => runImport(file, options, runOptions),
  };
}

/** `prepareHevyImport` then `run`, for callers that don't show the counts first. */
export async function importHevyRows(
  rows: Iterable<HevyCsvRow> | AsyncIterable<HevyCsvRow>,
  options: HevyImportOptions,
  runOptions?: HevyImportRunOptions,
): Promise<HevyImportResult> {
  const prepared = await prepareHevyImport(rows, options);
  return prepared.run(runOptions);
}

async function runImport(
  file: GroupedHevyFile,
  options: HevyImportOptions,
  runOptions: HevyImportRunOptions,
): Promise<HevyImportResult> {
  const userId = options.userId.toLowerCase();
  const store = options.store;
  const now = options.now ?? (() => Date.now());
  const writer: LocalWriter = createLocalWriter({
    ownerId: userId,
    now,
    generateId: options.generateId ?? createUuidv7Generator({ now }),
  });
  const maxRows = Math.max(
    1,
    options.maxRowsPerTransaction ?? HEVY_IMPORT_MAX_ROWS_PER_TRANSACTION,
  );
  const yieldToUi = options.yieldToUi ?? defaultYieldToUi;
  const include = runOptions.includeAfterFirstLiteWorkout ?? false;
  const addedWasHelp = runOptions.addedWasHelp ?? false;

  const result: HevyImportResult = {
    includedAfterFirstLiteWorkout: include,
    workoutsImported: 0,
    entriesImported: 0,
    setsImported: 0,
    customExercisesCreated: 0,
    customExercisesReused: 0,
    skippedAlreadyImported: 0,
    skippedDeletedBefore: 0,
    skippedAfterFirstLiteWorkout: 0,
    skippedUnreadable: 0,
    opsAppended: 0,
    prPatches: 0,
    transactions: 0,
  };

  // Decide the skip rules once, against a fresh read. Chunks check
  // existence again, so a workout that arrives by pull mid-run is skipped.
  const local = await store.transaction(async (tx) => {
    await assertReady(tx);
    return readLocalSnapshot(tx, userId, file);
  });
  result.transactions += 1;

  const toWrite: HevyWorkoutPlan[] = [];
  for (const w of file.workouts) {
    const c = classify(w, local);
    if (c === "import" || (c === "afterFirstLiteWorkout" && include)) {
      toWrite.push(w);
    } else if (c === "unreadable") {
      result.skippedUnreadable += 1;
    } else if (c === "alreadyImported") {
      result.skippedAlreadyImported += 1;
    } else if (c === "deletedBefore") {
      result.skippedDeletedBefore += 1;
    } else {
      result.skippedAfterFirstLiteWorkout += 1;
    }
  }
  // startedAt order; ties keep file order, so every run sorts the same way.
  toWrite.sort(
    (a, b) =>
      (a.startedAtMs as number) - (b.startedAtMs as number) ||
      a.fileOrder - b.fileOrder,
  );

  const exerciseIdByTitle = new Map<
    string,
    { id: Uuid; customKind: ExerciseKind | null }
  >();
  const resolveExercise = (rawTitle: string) => {
    let resolved = exerciseIdByTitle.get(rawTitle);
    if (!resolved) {
      resolved = planExercise(rawTitle, file, userId, options.mapExercise);
      exerciseIdByTitle.set(rawTitle, resolved);
    }
    return resolved;
  };

  const progress: HevyImportProgress = {
    phase: "writing",
    workoutsTotal: toWrite.length,
    workoutsDone: 0,
    workoutsImported: 0,
    setsImported: 0,
  };
  runOptions.onProgress?.({ ...progress });

  // Counted after commit, so a rolled-back chunk counts nothing.
  const createdCustom = new Set<Uuid>();
  const reusedCustom = new Set<Uuid>();

  for (let start = 0; start < toWrite.length; ) {
    if (start > 0) await yieldToUi();
    let end = start;
    let rowsInChunk = 0;
    while (end < toWrite.length) {
      const n = workoutRowCount(toWrite[end] as HevyWorkoutPlan);
      if (end > start && rowsInChunk + n > maxRows) break;
      rowsInChunk += n;
      end += 1;
    }
    const chunk = toWrite.slice(start, end);
    start = end;
    const chunkResult = await store.transaction(async (tx) => {
      await assertReady(tx);
      const r = {
        workouts: 0,
        entries: 0,
        sets: 0,
        ops: 0,
        customCreated: [] as Uuid[],
        customExisting: [] as Uuid[],
        alreadyImported: 0,
        deletedBefore: 0,
      };
      const meta = await tx.getMetadata();
      const deletedNow = new Set(meta.hevyDeletedSkippedIds);

      const writable: HevyWorkoutPlan[] = [];
      for (const w of chunk) {
        const id = w.id as Uuid;
        if ((await tx.getWorkout(id)) !== null) {
          r.alreadyImported += 1;
        } else if (deletedNow.has(id)) {
          r.deletedBefore += 1;
        } else {
          writable.push(w);
        }
      }

      // Custom exercises first, in order of first use in the chunk.
      const customDone = new Set<Uuid>();
      for (const w of writable) {
        for (const e of w.entries) {
          const ex = resolveExercise(e.rawExerciseTitle);
          if (ex.customKind === null || customDone.has(ex.id)) continue;
          customDone.add(ex.id);
          const existing = await tx.getCustomExercise(ex.id);
          if (existing !== null) {
            // `kind` is immutable, so the stored one wins over this file's
            // guess, for the PR hook too.
            ex.customKind = existing.kind as ExerciseKind;
            r.customExisting.push(ex.id);
            continue;
          }
          await writer.createCustomExercise(tx, ex.id, {
            name: customExerciseName(e.rawExerciseTitle),
            kind: ex.customKind,
          });
          r.customCreated.push(ex.id);
          r.ops += 1;
        }
      }

      // Then each workout, and for each entry the entry and its sets.
      for (const w of writable) {
        const workoutId = w.id as Uuid;
        // One batch per workout: the record check reads earlier workouts
        // straight from SQLite, so they must be written by then.
        const rowIds = {
          workoutIds: [workoutId],
          entryIds: w.entries.map((e) => e.id),
          setIds: w.entries.flatMap((e) => e.sets.map((s) => s.id)),
        };
        await tx.withWorkoutRows(rowIds, async (batch) => {
          const startedAt = toWireTimestamp(w.startedAtMs as number);
          await writer.createWorkout(batch, workoutId, {
            title: w.title,
            notes: w.notes,
            startedAt,
            finishedAt: toWireTimestamp(w.finishedAtMs as number),
            source: "hevy",
          });
          r.ops += 1;
          for (const e of w.entries) {
            const ex = resolveExercise(e.rawExerciseTitle);
            await writer.createEntry(batch, e.id, {
              workoutId,
              exerciseId: ex.id,
              position: e.index,
              supersetGroup: e.supersetGroup,
              notes: e.notes,
            });
            r.entries += 1;
            r.ops += 1;
            const help = addedWasHelp && isAssisted(ex);
            for (const s of e.sets) {
              const weightG =
                help && canBeHelp(s.weightG) ? -s.weightG : s.weightG;
              const prKinds = await options.computePrKinds(batch, {
                setId: s.id,
                workoutId,
                entryId: e.id,
                exerciseId: ex.id,
                customExerciseKind: ex.customKind,
                workoutStartedAt: startedAt,
                completedAt: startedAt,
                type: s.type,
                weightG,
                reps: s.reps,
                durationS: s.durationS,
                distanceM: s.distanceM,
                rpe: s.rpe,
              });
              await writer.createSet(batch, s.id, {
                workoutId,
                entryId: e.id,
                position: s.position,
                type: s.type,
                weightG,
                reps: s.reps,
                durationS: s.durationS,
                distanceM: s.distanceM,
                rpe: s.rpe,
                completedAt: startedAt,
                prKinds: [...new Set(prKinds)],
              });
              r.sets += 1;
              r.ops += 1;
            }
          }
        });
        r.workouts += 1;
      }
      return r;
    });
    result.transactions += 1;
    result.workoutsImported += chunkResult.workouts;
    result.entriesImported += chunkResult.entries;
    result.setsImported += chunkResult.sets;
    result.opsAppended += chunkResult.ops;
    for (const id of chunkResult.customCreated) createdCustom.add(id);
    for (const id of chunkResult.customExisting) {
      if (!createdCustom.has(id)) reusedCustom.add(id);
    }
    result.customExercisesCreated = createdCustom.size;
    result.customExercisesReused = reusedCustom.size;
    result.skippedAlreadyImported += chunkResult.alreadyImported;
    result.skippedDeletedBefore += chunkResult.deletedBefore;
    progress.workoutsDone += chunk.length;
    progress.workoutsImported += chunkResult.workouts;
    progress.setsImported += chunkResult.sets;
    runOptions.onProgress?.({ ...progress });
    runOptions.onChunkCommitted?.();
  }

  if (toWrite.length > 0) await yieldToUi();
  progress.phase = "recomputing";
  runOptions.onProgress?.({ ...progress });
  const patches = await store.transaction(async (tx) => {
    await assertReady(tx);
    // Earliest stored start of a workout from this file on the device,
    // written by this run or an interrupted earlier one. Stored, not parsed
    // again: the zone may have changed, or the user edited the start.
    let earliestMs: number | null = null;
    for (const w of file.workouts) {
      if (w.id === null) continue;
      const row = await tx.getWorkout(w.id);
      if (row === null) continue;
      const ms = Date.parse(row.startedAt);
      if (Number.isFinite(ms) && (earliestMs === null || ms < earliestMs)) {
        earliestMs = ms;
      }
    }
    const updates = await options.recomputePrKinds(tx, {
      earliestImportedStartedAt:
        earliestMs === null ? null : toWireTimestamp(earliestMs),
    });
    let n = 0;
    for (const u of updates) {
      const existing = await tx.getSet(u.setId);
      if (!existing || existing.ownerId !== userId) continue;
      if (samePrKinds(existing.prKinds, u.prKinds)) continue;
      await writer.patchSet(tx, u.setId, { prKinds: [...new Set(u.prKinds)] });
      n += 1;
    }
    return n;
  });
  result.transactions += 1;
  result.prPatches = patches;
  result.opsAppended += patches;
  if (patches > 0) runOptions.onChunkCommitted?.();

  progress.phase = "done";
  runOptions.onProgress?.({ ...progress });
  return result;
}

/** Settings' "N workouts skipped because you deleted them". */
export async function readHevyDeletedSkippedCount(
  store: SyncStore,
): Promise<number> {
  return store.transaction(
    async (tx) => (await tx.getMetadata()).hevyDeletedSkippedIds.length,
  );
}
