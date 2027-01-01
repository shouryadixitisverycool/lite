import {
  ActiveWorkoutExistsError,
  createRoutineFolder,
  deleteRoutine,
  deleteRoutineFolder,
  duplicateRoutine,
  RoutineFolderNotFoundError,
  RoutineNotFoundError,
  RoutineValidationError,
  renameRoutineFolder,
  type SyncStoreTx,
  startWorkoutFromRoutine,
  type Uuid,
  updateRoutine,
} from "@lite/core";
import { useRouter } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { Alert } from "react-native";
import { useAppStore } from "@/data/app-store";
import { writeLocal } from "@/data/write";
import { validationMessage } from "@/routines/logic";
import { confirmAction, notify } from "@/settings/confirm";
import { NOTHING_CHANGED, notifyFailure } from "@/settings/failure";
import { Haptic } from "@/ui/haptic";
import {
  useOpenWorkout,
  useRefreshActiveWorkout,
} from "@/workout/active-workout";
import { startOnce } from "@/workout/start-once";

/** What's saving, so its button can show busy. One write at a time. */
export interface Busy {
  kind:
    | "start"
    | "duplicate"
    | "delete"
    | "move"
    | "newFolder"
    | "renameFolder"
    | "deleteFolder";
  id: Uuid | null;
}

export type FolderResult =
  { ok: true; folderId: Uuid } | { ok: false; message: string | null };

export type Outcome<T> = { ok: true; value: T } | { ok: false; error: unknown };

/** The message for a folder name core refused, or null if it's something else. */
export function folderNameError(e: unknown): string | null {
  if (!(e instanceof RoutineValidationError)) return null;
  if (e.reason === "empty_name") return "Give the folder a name.";
  if (e.reason === "name_too_long") return "That name is too long.";
  if (e.reason === "invalid_text") return "Remove the unusual characters.";
  return null;
}

/**
 * Runs one local write at a time and marks sync dirty after each. A second
 * tap while a write is saving returns null at once and writes nothing, so a
 * double tap on Start can't start two workouts.
 */
export function useGuardedWrite() {
  const app = useAppStore();
  const [busy, setBusy] = useState<Busy | null>(null);
  const inFlight = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const write = useCallback(
    async <T>(
      what: Busy,
      fn: (tx: SyncStoreTx) => Promise<T>,
      /**
       * Runs after a successful write while the guard is still up, like the
       * list re-read. Otherwise a form still open during the re-read could
       * submit again.
       */
      after?: () => unknown,
    ): Promise<Outcome<T> | null> => {
      if (inFlight.current) return null;
      inFlight.current = true;
      setBusy(what);
      try {
        const value = await writeLocal(app, fn);
        await after?.();
        return { ok: true, value };
      } catch (error) {
        return { ok: false, error };
      } finally {
        inFlight.current = false;
        if (mounted.current) setBusy(null);
      }
    },
    [app],
  );
  return { write, busy, mounted };
}

/**
 * The routines list's writes: start a workout, duplicate, move, delete, and
 * the folder operations. Each calls `onListChanged` to re-read when it lands. With
 * `openStarted`, a started workout opens that way instead of replacing the screen.
 */
export function useRoutineActions(
  onListChanged: () => unknown,
  openStarted?: () => unknown,
) {
  const app = useAppStore();
  const router = useRouter();
  const openWorkout = useOpenWorkout();
  const { write, busy, mounted } = useGuardedWrite();
  // The start button beside the tabs has its own copy of the routines.
  const refreshStart = useRefreshActiveWorkout();
  const onChanged = useCallback(
    () => Promise.all([onListChanged(), refreshStart()]),
    [onListChanged, refreshStart],
  );

  const failed = useCallback(
    (title: string, e: unknown) => {
      if (!mounted.current) return;
      if (e instanceof RoutineNotFoundError) {
        Alert.alert("Routine not found", "It was deleted on another device.");
        void onChanged();
        return;
      }
      if (e instanceof RoutineFolderNotFoundError) {
        Alert.alert("Folder not found", "It was deleted on another device.");
        void onChanged();
        return;
      }
      // Core refused it, so trying again would fail the same way.
      if (e instanceof RoutineValidationError) {
        notify(title, validationMessage(e.reason).message);
        return;
      }
      notifyFailure(title, e, NOTHING_CHANGED);
    },
    [mounted, onChanged],
  );

  /** A name core refused, for the field. Anything else alerts and returns null. */
  const nameFailure = useCallback(
    (e: unknown): string | null => {
      const message = folderNameError(e);
      if (message === null) failed("Couldn't save the folder", e);
      return message;
    },
    [failed],
  );

  const start = useCallback(
    (routine: { id: Uuid; name: string }) =>
      startOnce(async () => {
        const r = await write({ kind: "start", id: routine.id }, (tx) =>
          startWorkoutFromRoutine(tx, app.writer, app.db, {
            ownerId: app.ownerId,
            routineId: routine.id,
            workoutId: app.newId(),
            startedAt: new Date().toISOString(),
            nextId: app.newId,
          }),
        );
        if (r === null || !mounted.current) return;
        if (r.ok) {
          Haptic.confirm();
          // From elsewhere the workout takes this screen's place, so back and the summary's Done go home (spec call 88).
          if (openStarted) await openStarted();
          else router.replace("/workout");
          return;
        }
        if (r.error instanceof ActiveWorkoutExistsError) {
          Haptic.reject();
          void confirmAction({
            title: "Go to your current workout?",
            message: `Finish or discard it before starting ${routine.name}.`,
            confirm: "Go to workout",
            haptic: "none",
          }).then((ok) => ok && openWorkout());
          return;
        }
        failed("Couldn't start the workout", r.error);
      }),
    [app, router, openStarted, openWorkout, write, failed, mounted],
  );

  /** The copy's id, or null when there is none. */
  const duplicate = useCallback(
    async (routineId: Uuid): Promise<Uuid | null> => {
      const copyId = app.newId();
      const r = await write(
        { kind: "duplicate", id: routineId },
        (tx) =>
          duplicateRoutine(tx, app.writer, app.db, {
            ownerId: app.ownerId,
            sourceRoutineId: routineId,
            routineId: copyId,
          }),
        onChanged,
      );
      if (r === null) return null;
      if (!r.ok) {
        failed("Couldn't duplicate the routine", r.error);
        return null;
      }
      Haptic.confirm();
      return copyId;
    },
    [app, write, failed, onChanged],
  );

  const remove = useCallback(
    async (routineId: Uuid) => {
      const r = await write(
        { kind: "delete", id: routineId },
        (tx) =>
          deleteRoutine(tx, app.writer, {
            ownerId: app.ownerId,
            routineId,
          }),
        onChanged,
      );
      if (r === null) return false;
      if (!r.ok) {
        failed("Couldn't delete the routine", r.error);
        return false;
      }
      return true;
    },
    [app, write, failed, onChanged],
  );

  /** Whether it saved. False also when another write was in the way. */
  const move = useCallback(
    async (routineId: Uuid, folderId: Uuid | null) => {
      const r = await write(
        { kind: "move", id: routineId },
        (tx) =>
          updateRoutine(tx, app.writer, app.db, {
            ownerId: app.ownerId,
            routineId,
            folderId,
          }),
        onChanged,
      );
      if (r === null) return false;
      if (!r.ok) {
        failed("Couldn't move the routine", r.error);
        return false;
      }
      return true;
    },
    [app, write, failed, onChanged],
  );

  /** The new folder's id, or the message to show by the name field (null when an alert already said it). */
  const createFolder = useCallback(
    async (name: string): Promise<FolderResult> => {
      const folderId = app.newId();
      const r = await write(
        { kind: "newFolder", id: null },
        (tx) =>
          createRoutineFolder(tx, app.writer, app.db, {
            ownerId: app.ownerId,
            folderId,
            name,
          }),
        onChanged,
      );
      if (r === null) return { ok: false, message: null };
      if (!r.ok) return { ok: false, message: nameFailure(r.error) };
      return { ok: true, folderId };
    },
    [app, write, onChanged, nameFailure],
  );

  const renameFolder = useCallback(
    async (folderId: Uuid, name: string): Promise<FolderResult> => {
      const r = await write(
        { kind: "renameFolder", id: folderId },
        (tx) =>
          renameRoutineFolder(tx, app.writer, {
            ownerId: app.ownerId,
            folderId,
            name,
          }),
        onChanged,
      );
      if (r === null) return { ok: false, message: null };
      if (!r.ok) return { ok: false, message: nameFailure(r.error) };
      return { ok: true, folderId };
    },
    [app, write, onChanged, nameFailure],
  );

  const deleteFolder = useCallback(
    async (folderId: Uuid) => {
      const r = await write(
        { kind: "deleteFolder", id: folderId },
        (tx) =>
          deleteRoutineFolder(tx, app.writer, {
            ownerId: app.ownerId,
            folderId,
          }),
        onChanged,
      );
      if (r === null) return false;
      if (!r.ok) {
        failed("Couldn't delete the folder", r.error);
        return false;
      }
      return true;
    },
    [app, write, failed, onChanged],
  );

  return {
    busy,
    start,
    duplicate,
    remove,
    move,
    createFolder,
    renameFolder,
    deleteFolder,
  };
}
