import { DatabaseSync } from "node:sqlite";
import {
  readFriendProfile,
  readFriendsOverview,
  readIncomingReactions,
  SqliteSyncStore,
} from "@lite/core";
import { expect, it } from "vitest";
import { expoSqliteDriver } from "../data/expo-sqlite-driver";
import { fakeExpoDatabase } from "../data/fake-expo-database";
import { readTowers } from "../scene/timeline-data";
import { seedFakeFriends } from "./dev-seed";

const ME = "0193c8a1-0000-7000-8000-000000000001";

it("seeds a live friend, a friend with months of history and one with none, twice without duplicates", async () => {
  const db = expoSqliteDriver(fakeExpoDatabase(new DatabaseSync(":memory:")));
  const store = await SqliteSyncStore.open(db);
  const nowMs = Date.now();
  await store.transaction((tx) => seedFakeFriends(tx, ME, nowMs));
  await store.transaction((tx) => seedFakeFriends(tx, ME, nowMs));

  const { friends } = await store.read((d) =>
    readFriendsOverview(d, { nowMs }),
  );
  const [mira, jun, noa] = friends;
  expect(friends.map((f) => f.owner.displayName)).toEqual([
    "Mira",
    "Jun",
    "Noa",
  ]);
  expect(mira?.activity).toMatchObject({
    kind: "training_now",
    completedSetCount: 4,
  });
  expect(mira?.liveWorkoutTitle).toBe("Leg day");
  expect(mira?.livePrSets).toHaveLength(1);
  expect(jun?.activity.kind).toBe("last_workout");
  const last = jun?.lastWorkout;
  expect(last?.workout.notes).toMatch(/Paused every bench rep/);
  expect(last?.exercises.map((e) => e.completedSetCount)).toEqual([
    4, 2, 2, 2, 1,
  ]);
  expect(last?.prSets).toHaveLength(1);
  expect(last?.totalVolumeG).toBeGreaterThan(0);
  expect(noa?.lastWorkout).toBeNull();

  // Enough history for the profile's calendar, streak and second page.
  const profile = await store.read((d) =>
    readFriendProfile(d, { friendId: jun?.owner.userId ?? "", nowMs }),
  );
  expect(profile?.stats.totalWorkouts).toBeGreaterThan(20);
  expect(profile?.nextCursor).not.toBeNull();
  expect(profile?.trainedDays.length).toBeGreaterThan(20);
  // Friends clapped for your PRs.
  const reactions = await store.read((d) =>
    readIncomingReactions(d, { ownerId: ME }),
  );
  expect(reactions.length).toBeGreaterThan(0);
});

it("keeps friends that a pull already brought", async () => {
  const db = expoSqliteDriver(fakeExpoDatabase(new DatabaseSync(":memory:")));
  const store = await SqliteSyncStore.open(db);
  const ria = "0193c8a1-0000-7000-8000-000000000002";
  await store.transaction((tx) =>
    tx.setMetadata({
      owners: [
        { userId: ME, self: true, displayName: "Sam", friendsSince: null },
        { userId: ria, self: false, displayName: "Ria", friendsSince: null },
      ],
    }),
  );
  await store.transaction((tx) => seedFakeFriends(tx, ME, Date.now()));

  const { friends } = await store.read((d) =>
    readFriendsOverview(d, { nowMs: Date.now() }),
  );
  expect(friends.map((f) => f.owner.displayName).sort()).toEqual([
    "Jun",
    "Mira",
    "Noa",
    "Ria",
  ]);
});

it("stands a workout on the timeline before its first set is logged", async () => {
  const db = expoSqliteDriver(fakeExpoDatabase(new DatabaseSync(":memory:")));
  const store = await SqliteSyncStore.open(db);
  const ria = "0193c8a1-0000-7000-8000-000000000002";
  const startedAt = "2026-06-15T12:00:00.000Z";
  const row = { ownerId: ria, syncError: false };
  const workout = {
    ...row,
    updatedAt: startedAt,
    title: "Push",
    notes: null,
    startedAt,
    finishedAt: null,
    routineId: null,
    source: "app" as const,
  };
  const at = (n: number) => `0193c8a1-0000-7000-8000-0000000001${n}0`;
  const read = () => store.read((d) => readTowers(d, ria, new Map()));
  await store.transaction((tx) => tx.upsertWorkout({ ...workout, id: at(1) }));
  expect(await read()).toMatchObject([
    { id: at(1), live: true, sets: 0, segments: [] },
  ]);

  await store.transaction(async (tx) => {
    await tx.upsertEntry({
      ...row,
      id: at(2),
      workoutId: at(1),
      exerciseId: "fd716110-6a09-5a37-9f80-4fe1cfcb8e15",
      position: 0,
      supersetGroup: null,
      restSeconds: null,
      notes: null,
    });
    for (const [position, completedAt] of [startedAt, null].entries())
      await tx.upsertSet({
        ...row,
        id: at(3 + position),
        workoutId: at(1),
        entryId: at(2),
        position,
        type: "normal",
        weightG: 60_000,
        reps: 5,
        durationS: null,
        distanceM: null,
        rpe: null,
        completedAt,
        prKinds: [],
      });
  });
  expect(await read()).toMatchObject([
    { sets: 1, volumeG: 300_000, segments: [{ sets: 1, open: 1 }] },
  ]);

  // Once it's finished, a set nobody did doesn't count.
  await store.transaction((tx) =>
    tx.upsertWorkout({
      ...workout,
      id: at(1),
      finishedAt: "2026-06-15T13:00:00.000Z",
    }),
  );
  const [done] = await read();
  expect(done).toMatchObject({ live: false, sets: 1 });
  expect(done?.segments[0]?.open).toBeUndefined();
});
