// What the start button does and what its drawer lists. Free of React Native so vitest runs it in Node.
import {
  type ReadRoutinesResult,
  type RoutineSummary,
  readRoutines,
  type SqlDatabase,
  type Uuid,
} from "@lite/core";
import { routinesInOrder, routinesOn, weekdayAt } from "../routines/weekdays";

export interface Routines {
  list: ReadRoutinesResult;
  /** When each routine was last finished. One that isn't here never was. */
  finishedMs: ReadonlyMap<Uuid, number>;
}

export interface StartPlan {
  /** Planned for today and not done yet. */
  today: RoutineSummary[];
  /** The rest, the one to do next first and those done today last. */
  others: RoutineSummary[];
  /** The one to do next. Null on a day that still has one planned, and before the first finished routine. */
  upNext: Uuid | null;
  finishedMs: ReadonlyMap<Uuid, number>;
}

/** Workouts to look back through. A routine last done before these counts as never done. */
const LOOK_BACK = 200;

/** Run it inside `store.read()`. */
export async function readRoutinesToStart(
  db: SqlDatabase,
  ownerId: Uuid,
): Promise<Routines> {
  const list = await readRoutines(db, { ownerId });
  const finished = await db.all<{
    routineId: Uuid;
    finishedAt: string;
  }>(
    `SELECT routine_id AS routineId, finished_at AS finishedAt
     FROM workouts INDEXED BY workouts_owner_finished
     WHERE owner_id = ? AND finished_at IS NOT NULL
       AND routine_id IS NOT NULL
     ORDER BY started_at_ms DESC, id DESC LIMIT ${LOOK_BACK}`,
    [ownerId],
  );
  const finishedMs = new Map<Uuid, number>();
  for (const { routineId, finishedAt } of finished) {
    const ms = Date.parse(finishedAt);
    if (Number.isNaN(ms)) continue;
    finishedMs.set(routineId, Math.max(ms, finishedMs.get(routineId) ?? ms));
  }
  return { list, finishedMs };
}

/** A routine you haven't done for this long before your latest one has left the rotation. */
const ROTATION_MS = 21 * 24 * 3_600_000;

/**
 * The order to do routines in: the one finished longest ago first, among those
 * in use, then the ones never done, then the ones you stopped using. "In use"
 * counts back from your latest routine and not from today, so a holiday
 * changes nothing. Ties keep the order they came in.
 */
export function inRotation<T extends { id: Uuid }>(
  routines: readonly T[],
  finishedMs: ReadonlyMap<Uuid, number>,
): T[] {
  const times = routines.flatMap((r) => finishedMs.get(r.id) ?? []);
  const since = Math.max(...times) - ROTATION_MS;
  const group = (at: number | undefined) =>
    at === undefined ? 1 : at >= since ? 0 : 2;
  return [...routines].sort((a, b) => {
    const [x, y] = [finishedMs.get(a.id), finishedMs.get(b.id)];
    return group(x) - group(y) || (x ?? 0) - (y ?? 0);
  });
}

/** Splits the routines up for the day `nowMs` is in, by the phone's own time zone. */
export function planStart(
  { list, finishedMs }: Routines,
  nowMs: number,
): StartPlan {
  const day = new Date(nowMs).toDateString();
  const done = (r: RoutineSummary) => {
    const at = finishedMs.get(r.id);
    return at !== undefined && new Date(at).toDateString() === day;
  };
  const today = routinesOn(list, weekdayAt(nowMs)).filter((r) => !done(r));
  const rotation = inRotation(routinesInOrder(list), finishedMs).filter(
    (r) => !today.includes(r),
  );
  const others = [
    ...rotation.filter((r) => !done(r)),
    ...rotation.filter(done),
  ];
  const next = others[0];
  return {
    today,
    others,
    upNext:
      next && !done(next) && today.length === 0 && finishedMs.size > 0
        ? next.id
        : null,
    finishedMs,
  };
}
