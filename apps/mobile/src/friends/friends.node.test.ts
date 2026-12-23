import { DatabaseSync } from "node:sqlite";
import {
  readFriendProfile,
  readFriendsOverview,
  readIncomingActivity,
  SqliteSyncStore,
} from "@lite/core";
import { expect, it } from "vitest";
import { expoSqliteDriver } from "../data/expo-sqlite-driver";
import { fakeExpoDatabase } from "../data/fake-expo-database";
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
  // Friends reacted to and commented on your workouts, and some of it is new.
  const incoming = await store.read((d) =>
    readIncomingActivity(d, { ownerId: ME }),
  );
  expect(new Set(incoming.items.map((i) => i.kind))).toEqual(
    new Set(["comment", "reaction"]),
  );
  expect(incoming.unreadCount).toBe(2);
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
