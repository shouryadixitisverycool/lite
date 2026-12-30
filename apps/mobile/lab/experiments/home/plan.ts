// What to train next. Today's routines follow the same rules as
// workout/start-plan.ts on `feat/start-today-button`, so Home and the bar's
// button name the same ones. What comes after today differs: a day you planned
// wins here, and that file only looks at whose turn it is. Merge the two later.
import type {
  ReadRoutinesResult,
  RoutineSummary,
  SqlDatabase,
  Uuid,
  Weekday,
} from "@lite/core";
import { groupRoutines } from "@/routines/logic";
import { routinesOn, weekdayAt } from "@/routines/weekdays";

const LOOK_BACK = 200;
const ROTATION_MS = 21 * 24 * 3_600_000;

export async function readFinished(
  db: SqlDatabase,
  ownerId: Uuid,
): Promise<ReadonlyMap<Uuid, number>> {
  const rows = await db.all<{ routineId: Uuid | null; finishedAt: string }>(
    `SELECT routine_id AS routineId, finished_at AS finishedAt
     FROM workouts INDEXED BY workouts_owner_finished
     WHERE owner_id = ? AND finished_at IS NOT NULL
     ORDER BY started_at_ms DESC, id DESC LIMIT ${LOOK_BACK}`,
    [ownerId],
  );
  const out = new Map<Uuid, number>();
  for (const { routineId, finishedAt } of rows) {
    const ms = Date.parse(finishedAt);
    if (routineId === null || Number.isNaN(ms)) continue;
    out.set(routineId, Math.max(ms, out.get(routineId) ?? ms));
  }
  return out;
}

export interface NextUp {
  routine: RoutineSummary;
  /** The next planned day, when it has one. */
  day: Weekday | null;
}

/** Planned for today and not done yet, and what comes after that. */
export function planOf(
  list: ReadRoutinesResult,
  finishedMs: ReadonlyMap<Uuid, number>,
  nowMs: number,
): { today: RoutineSummary[]; next: NextUp | null } {
  const day = new Date(nowMs).toDateString();
  const done = (r: RoutineSummary) => {
    const at = finishedMs.get(r.id);
    return at !== undefined && new Date(at).toDateString() === day;
  };
  const weekday = weekdayAt(nowMs);
  const today = routinesOn(list, weekday).filter((r) => !done(r));
  // The next planned day says more than a rotation does.
  for (let i = 1; i < 7; i++) {
    const on = (((weekday - 1 + i) % 7) + 1) as Weekday;
    const [routine] = routinesOn(list, on);
    if (routine) return { today, next: { routine, day: on } };
  }
  const { folders, unfiled } = groupRoutines(list);
  const all = [...folders.flatMap((f) => f.routines), ...unfiled];
  const since = Math.max(...finishedMs.values()) - ROTATION_MS;
  const group = (at: number | undefined) =>
    at === undefined ? 1 : at >= since ? 0 : 2;
  const [routine] = all
    .filter((r) => !done(r) && !today.includes(r))
    .sort((a, b) => {
      const [x, y] = [finishedMs.get(a.id), finishedMs.get(b.id)];
      return group(x) - group(y) || (x ?? 0) - (y ?? 0);
    });
  return { today, next: routine ? { routine, day: null } : null };
}
