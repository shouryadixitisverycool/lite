import { notify } from "@/settings/confirm";

export const WORKOUT_FINISHED_TITLE = "Workout already finished";

/**
 * `addExercise` wrote nothing because the workout was finished, usually on
 * another device while the picker was open. Says so instead of buzzing as if
 * it worked. `saved` names a custom exercise that was still created.
 */
export function alertWorkoutFinished(saved?: string): void {
  notify(
    WORKOUT_FINISHED_TITLE,
    saved === undefined
      ? "It was finished on another device, so nothing was added."
      : `Saved "${saved}". The workout was finished on another device, so it wasn't added.`,
  );
}
