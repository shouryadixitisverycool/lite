import { describe, expect, it } from "vitest";
import {
  EVEN_SET,
  type FriendWorkoutWithDetails,
  isTrainingNow,
  type StoredExerciseEntry,
  type StoredWorkout,
  type StoredWorkoutSet,
  selectFriendActivity,
} from "../index.ts";

function makeWorkout(overrides: Partial<StoredWorkout> = {}): StoredWorkout {
  return {
    id: "0193c8a1-0000-7000-8000-000000000010",
    ownerId: "0193c8a1-0000-7000-8000-000000000002",
    updatedAt: "2026-12-15T09:30:00.000Z",
    title: "Push",
    notes: null,
    startedAt: "2026-12-15T09:00:00.000Z",
    finishedAt: null,
    routineId: null,
    source: "app",
    private: false,
    syncError: false,
    ...overrides,
  };
}

function makeEntry(
  overrides: Partial<StoredExerciseEntry> = {},
): StoredExerciseEntry {
  return {
    id: "0193c8a1-0000-7000-8000-000000000020",
    ownerId: "0193c8a1-0000-7000-8000-000000000002",
    workoutId: "0193c8a1-0000-7000-8000-000000000010",
    exerciseId: "0193c8a1-0000-7000-8000-000000000099",
    position: 0,
    supersetGroup: null,
    restSeconds: 120,
    notes: null,
    sides: null,
    syncError: false,
    ...overrides,
  };
}

function makeSet(overrides: Partial<StoredWorkoutSet> = {}): StoredWorkoutSet {
  return {
    id: "0193c8a1-0000-7000-8000-000000000030",
    ownerId: "0193c8a1-0000-7000-8000-000000000002",
    workoutId: "0193c8a1-0000-7000-8000-000000000010",
    entryId: "0193c8a1-0000-7000-8000-000000000020",
    position: 0,
    type: "normal",
    weightG: 100_000,
    reps: 5,
    durationS: null,
    distanceM: null,
    rpe: null,
    completedAt: "2026-12-15T09:10:00.000Z",
    ...EVEN_SET,
    prKinds: [],
    syncError: false,
    ...overrides,
  };
}

describe("isTrainingNow", () => {
  it("uses serverClockOffsetMs to evaluate the 3-hour window accurately even with a wrong phone clock", () => {
    const workout = makeWorkout({ updatedAt: "2026-12-15T09:00:00.000Z" });
    const serverNow = Date.parse("2026-12-15T11:59:59.000Z"); // 2h 59m 59s after updatedAt

    // Phone clock is 5 hours ahead of server -> offset is -5 hours.
    const wrongPhoneNow = serverNow + 5 * 60 * 60 * 1000;
    const clockOffsetMs = serverNow - wrongPhoneNow;

    expect(isTrainingNow(workout, wrongPhoneNow, clockOffsetMs)).toBe(true);

    // 1 second later, adjusted age is exactly 3 hours -> no longer training now.
    expect(isTrainingNow(workout, wrongPhoneNow + 1000, clockOffsetMs)).toBe(
      false,
    );
  });

  it("returns false for finished workouts or missing updatedAt", () => {
    const now = Date.parse("2026-12-15T09:35:00.000Z");
    expect(
      isTrainingNow(
        makeWorkout({ finishedAt: "2026-12-15T09:34:00.000Z" }),
        now,
        0,
      ),
    ).toBe(false);
    expect(isTrainingNow(makeWorkout({ updatedAt: null }), now, 0)).toBe(false);
  });
});

describe("selectFriendActivity", () => {
  const now = Date.parse("2026-12-15T10:00:00.000Z");

  it("picks the latest-started active workout and reports current exercise and completed set count", () => {
    const benchId = "0193c8a1-0000-7000-8000-000000000101";
    const rowId = "0193c8a1-0000-7000-8000-000000000102";

    const olderLive: FriendWorkoutWithDetails = {
      workout: makeWorkout({
        id: "0193c8a1-0000-7000-8000-000000000011",
        startedAt: "2026-12-15T08:00:00.000Z",
        updatedAt: "2026-12-15T09:50:00.000Z",
      }),
      entries: [],
      sets: [],
    };

    const newerLive: FriendWorkoutWithDetails = {
      workout: makeWorkout({
        id: "0193c8a1-0000-7000-8000-000000000012",
        startedAt: "2026-12-15T09:15:00.000Z",
        updatedAt: "2026-12-15T09:55:00.000Z",
      }),
      entries: [
        makeEntry({
          id: "e1",
          workoutId: "0193c8a1-0000-7000-8000-000000000012",
          exerciseId: benchId,
        }),
        makeEntry({
          id: "e2",
          workoutId: "0193c8a1-0000-7000-8000-000000000012",
          exerciseId: rowId,
          position: 1,
        }),
      ],
      sets: [
        makeSet({
          id: "s1",
          entryId: "e1",
          completedAt: "2026-12-15T09:20:00.000Z",
        }),
        makeSet({
          id: "s2",
          entryId: "e2",
          completedAt: "2026-12-15T09:30:00.000Z",
        }),
        makeSet({ id: "s3", entryId: "e2", position: 2, completedAt: null }),
        // A drop counts with its set, wherever it is in the list.
        makeSet({
          id: "s2d",
          entryId: "e2",
          type: "drop",
          position: 1,
          completedAt: "2026-12-15T09:31:00.000Z",
        }),
      ],
    };

    const status = selectFriendActivity([olderLive, newerLive], now, 0);
    expect(status.kind).toBe("training_now");
    if (status.kind === "training_now") {
      expect(status.workout.id).toBe(newerLive.workout.id);
      expect(status.completedSetCount).toBe(2);
      expect(status.currentExerciseId).toBe(rowId);
    }
  });

  it("reports null currentExerciseId (Just started) when an active workout has no completed sets", () => {
    const status = selectFriendActivity(
      [{ workout: makeWorkout(), entries: [], sets: [] }],
      now,
      0,
    );
    expect(status.kind).toBe("training_now");
    if (status.kind === "training_now") {
      expect(status.completedSetCount).toBe(0);
      expect(status.currentExerciseId).toBeNull();
    }
  });

  it("falls back to the finished workout with the latest startedAt after the 3-hour timeout", () => {
    const staleInProgress: FriendWorkoutWithDetails = {
      workout: makeWorkout({
        id: "stale",
        startedAt: "2026-12-15T06:00:00.000Z",
        updatedAt: "2026-12-15T06:30:00.000Z",
        finishedAt: null,
      }),
      entries: [],
      sets: [],
    };
    const oldFinished: FriendWorkoutWithDetails = {
      workout: makeWorkout({
        id: "old-finished",
        startedAt: "2026-12-13T09:00:00.000Z",
        finishedAt: "2026-12-13T10:00:00.000Z",
      }),
      entries: [],
      sets: [],
    };
    const recentFinished: FriendWorkoutWithDetails = {
      workout: makeWorkout({
        id: "recent-finished",
        startedAt: "2026-12-14T18:00:00.000Z",
        finishedAt: "2026-12-14T19:00:00.000Z",
      }),
      entries: [],
      sets: [],
    };

    const status = selectFriendActivity(
      [staleInProgress, oldFinished, recentFinished],
      now,
      0,
    );
    expect(status.kind).toBe("last_workout");
    if (status.kind === "last_workout") {
      expect(status.workout.id).toBe("recent-finished");
    }
  });
});

describe("a timestamp that doesn't parse", () => {
  it("never makes a workout the latest", () => {
    const dated = makeWorkout({
      id: "0193c8a1-0000-7000-8000-000000000011",
      startedAt: "2026-12-10T09:00:00.000Z",
      finishedAt: "2026-12-10T10:00:00.000Z",
    });
    const odd = makeWorkout({
      id: "0193c8a1-0000-7000-8000-000000000012",
      startedAt: "not-a-date",
      finishedAt: "2026-12-09T10:00:00.000Z",
    });
    for (const workouts of [
      [dated, odd],
      [odd, dated],
    ])
      expect(
        selectFriendActivity(
          workouts.map((workout) => ({ workout, entries: [], sets: [] })),
          Date.parse("2026-12-15T10:00:00.000Z"),
          0,
        ),
      ).toEqual({ kind: "last_workout", workout: dated });
  });

  it("never makes a set the latest", () => {
    const odd = makeSet({
      id: "0193c8a1-0000-7000-8000-000000000031",
      completedAt: "not-a-date",
    });
    expect(
      selectFriendActivity(
        [
          {
            workout: makeWorkout(),
            entries: [makeEntry()],
            sets: [odd, makeSet()],
          },
        ],
        Date.parse("2026-12-15T09:31:00.000Z"),
        0,
      ),
    ).toMatchObject({ latestCompletedAt: "2026-12-15T09:10:00.000Z" });
  });
});
