import type { SqlDatabase, Uuid } from "@lite/core";
import type { PegSet } from "./pegs";

/**
 * Every done set of these workouts, grouped by exercise in order, for drawing
 * them as pegs. Works for your own and for friends' workouts, since both live
 * in the same tables. Run it inside `store.read()`.
 */
export async function readPegs(
  db: SqlDatabase,
  workoutIds: readonly Uuid[],
): Promise<Record<Uuid, PegSet[][]>> {
  if (workoutIds.length === 0) return {};
  const rows = await db.all<{
    workoutId: Uuid;
    entryId: Uuid;
    weightG: number | null;
    reps: number | null;
    prs: string | null;
  }>(
    `SELECT s.workout_id AS workoutId, s.entry_id AS entryId,
       s.weight_g AS weightG, s.reps, s.pr_kinds_json AS prs
     FROM sets s JOIN exercise_entries e ON e.id = s.entry_id
     WHERE s.completed_at IS NOT NULL
       AND s.workout_id IN (${workoutIds.map(() => "?").join(",")})
     ORDER BY e.position, e.id, s.position, s.id`,
    [...workoutIds],
  );
  const out: Record<Uuid, PegSet[][]> = {};
  let last = "";
  for (const r of rows) {
    const pegs = out[r.workoutId] ?? [];
    out[r.workoutId] = pegs;
    if (r.entryId !== last) pegs.push([]);
    last = r.entryId;
    pegs.at(-1)?.push({
      weightG: r.weightG,
      reps: r.reps,
      pr: r.prs !== null && r.prs.length > 2,
    });
  }
  return out;
}

/** The planned sets of every routine, as pegs. A routine row that doesn't parse draws as empty. */
export async function readRoutinePegs(
  db: SqlDatabase,
  ownerId: Uuid,
): Promise<Record<Uuid, PegSet[][]>> {
  const rows = await db.all<{ id: Uuid; json: string }>(
    "SELECT id, exercises_json AS json FROM routines WHERE owner_id = ?",
    [ownerId],
  );
  return Object.fromEntries(
    rows.map((r) => {
      try {
        const list = JSON.parse(r.json) as {
          sets?: { weightG?: number | null; reps?: number | null }[];
        }[];
        return [
          r.id,
          list.map((e) =>
            (e.sets ?? []).map((s) => ({
              weightG: s.weightG ?? null,
              reps: s.reps ?? 8,
            })),
          ),
        ];
      } catch {
        return [r.id, []];
      }
    }),
  );
}
