import { TRAINING_NOW_WINDOW_MS } from "../protocol/constants.ts";
import type { Timestamp, Uuid } from "../protocol/types.ts";
import type { LocalWriter, SyncStoreTx } from "../sync/store.ts";
import { hasTwoSides, type SplitFields } from "./split-sets.ts";

/**
 * How long after its last set a workout can still be finished as usual. Later
 * than this it was left running. Friends stop seeing it as "Training now" after
 * the same time.
 */
const LEFT_RUNNING_MS = TRAINING_NOW_WINDOW_MS;

/**
 * When a workout ended: the moment Finish was tapped, or the last logged set
 * when that was more than three hours earlier. It keeps the tapped time when no
 * set is logged, and when any set's time can't be right: unreadable, before the
 * start or after the finish.
 */
export function finishTime(
  startedAt: Timestamp,
  sets: readonly SplitFields[],
  tappedAt: Timestamp,
): Timestamp {
  const startMs = Date.parse(startedAt);
  const tappedMs = Date.parse(tappedAt);
  let last = startedAt;
  let lastMs = startMs;
  for (const set of sets) {
    for (const at of loggedTimes(set)) {
      const ms = Date.parse(at);
      if (!(ms >= startMs && ms <= tappedMs)) return tappedAt;
      if (ms > lastMs) {
        last = at;
        lastMs = ms;
      }
    }
  }
  return lastMs > startMs && tappedMs - lastMs > LEFT_RUNNING_MS
    ? last
    : tappedAt;
}

/** When each part of a set was logged: one time, or one for each side. */
function loggedTimes(set: SplitFields): Timestamp[] {
  const times = [
    set.completedAt,
    hasTwoSides(set) ? set.otherCompletedAt : null,
  ];
  return times.filter((at) => at !== null);
}

/**
 * Gives the user's own workouts that were left running the finish time they
 * would get today. Runs once per install, after a full sync, and is done in the
 * transaction that marks it done, so an interrupted one starts over. Changes
 * only `finishedAt`, and never an imported workout. Returns whether it changed
 * anything.
 *
 * Once is enough, and each run has a small risk: after someone deletes the last
 * sets of a long finished workout, it would move that workout's end. A new
 * install runs it again, because the mark stays on the phone.
 */
export async function repairFinishTimes(
  tx: SyncStoreTx,
  writer: LocalWriter,
  ownerId: Uuid,
): Promise<boolean> {
  const meta = await tx.getMetadata();
  if (meta.finishTimesRepaired || !meta.firstSyncDone || meta.pullUnfinished)
    return false;
  let changed = false;
  for (const workout of await tx.listWorkouts(ownerId)) {
    const { id, source, startedAt, finishedAt } = workout;
    if (source !== "app" || finishedAt === null) continue;
    // Most workouts are shorter than that, so their sets aren't read.
    if (!(Date.parse(finishedAt) - Date.parse(startedAt) > LEFT_RUNNING_MS))
      continue;
    const sets = await tx.listSetsByWorkout(id);
    const endedAt = finishTime(startedAt, sets, finishedAt);
    if (endedAt === finishedAt) continue;
    await writer.patchWorkout(tx, id, { finishedAt: endedAt });
    changed = true;
  }
  await tx.setMetadata({ finishTimesRepaired: true });
  return changed;
}
