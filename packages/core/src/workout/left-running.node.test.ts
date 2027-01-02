import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vitest";
import {
  createNodeSqliteDriver,
  readRecap,
  readSelfWorkoutDetail,
} from "../index.ts";
import { CURL, openTrainingStore, SAM } from "../sqlite/training-testing.ts";
import { finishTime } from "./finish-time.ts";
import { finishWorkout } from "./finish-workout.ts";
import type { SplitFields } from "./split-sets.ts";

const HOUR = 3_600_000;
const START = "2026-12-05T10:00:00.000Z";

const set = (
  completedAt: string | null,
  split: Partial<SplitFields> = {},
): SplitFields => ({
  weightG: 20_000,
  reps: 5,
  completedAt,
  side: null,
  otherWeightG: null,
  otherReps: null,
  otherCompletedAt: null,
  ...split,
});

it("ends a workout left running at its last set, in the recap too", async () => {
  const h = await openTrainingStore(
    createNodeSqliteDriver(new DatabaseSync(":memory:")),
  );
  for (const day of ["15", "18", "20", "24", "30"])
    await h.add({ at: `2026-12-${day}T10:00:00Z` });
  const left = await h.add({
    at: START,
    minutes: null,
    exercises: [[CURL, [{ g: 20_000, reps: 5 }]]],
  });
  await h.store.transaction(async (tx) => {
    const writer = h.writerFor(SAM);
    const [first] = await tx.listSetsByWorkout(left.id);
    if (!first) throw new Error("no set");
    await writer.patchSet(tx, first.id, {
      completedAt: "2026-12-05T11:00:00.000Z",
    });
    // Opened again 6 days and 18 hours later, and finished.
    await finishWorkout(tx, writer, left.id, "2026-12-12T04:00:00.000Z");
  });
  const recap = await h.store.read((q) =>
    readRecap(q, {
      ownerId: SAM,
      period: { kind: "month", year: 2026, month: 12 },
      nowMs: Date.parse("2027-01-02T00:00:00Z"),
    }),
  );
  expect(recap.totals.workouts).toBe(6);
  expect(recap.totals.durationMs).toBe(6 * HOUR);
  const detail = await h.store.read((q) =>
    readSelfWorkoutDetail(q, { ownerId: SAM, workoutId: left.id }),
  );
  expect(detail?.durationMs).toBe(HOUR);
});

it("takes the latest logged set, either side of a split one, and skips open ones", () => {
  const tapped = "2026-12-12T04:00:00.000Z";
  expect(
    finishTime(
      START,
      [
        set("2026-12-05T11:00:00.000Z", {
          side: "left",
          otherWeightG: 20_000,
          otherReps: 5,
          otherCompletedAt: "2026-12-05T11:02:00.000Z",
        }),
        set("2026-12-05T10:30:00.000Z"),
        set(null),
      ],
      tapped,
    ),
  ).toBe("2026-12-05T11:02:00.000Z");
});

it("keeps the tapped time up to three hours after the last set", () => {
  const sets = [set("2026-12-05T11:00:00.000Z")];
  const at = (tapped: string) => finishTime(START, sets, tapped);
  expect(at("2026-12-05T14:00:00.000Z")).toBe("2026-12-05T14:00:00.000Z");
  expect(at("2026-12-05T14:00:00.001Z")).toBe("2026-12-05T11:00:00.000Z");
});

it("keeps a long workout with sets all the way through", () => {
  const sets = ["11", "13", "15", "17"].map((h) =>
    set(`2026-12-05T${h}:00:00.000Z`),
  );
  expect(finishTime(START, sets, "2026-12-05T17:10:00.000Z")).toBe(
    "2026-12-05T17:10:00.000Z",
  );
});

it("keeps the tapped time when a set's time can't be right", () => {
  const tapped = "2026-12-12T04:00:00.000Z";
  const good = set("2026-12-05T11:00:00.000Z");
  for (const sets of [
    [],
    [set(null)],
    [set(START)],
    [set("2026-12-04T10:00:00.000Z")],
    [good, set("2026-12-13T10:00:00.000Z")],
    [good, set("yesterday")],
    [good, set("2026-12-04T10:00:00.000Z")],
  ])
    expect(finishTime(START, sets, tapped)).toBe(tapped);
  expect(finishTime("yesterday", [good], tapped)).toBe(tapped);
});
