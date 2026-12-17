import { DatabaseSync } from "node:sqlite";
import { readFriendsOverview, SqliteSyncStore } from "@lite/core";
import { expect, it } from "vitest";
import { expoSqliteDriver } from "../data/expo-sqlite-driver";
import { fakeExpoDatabase } from "../data/fake-expo-database";
import { seedFakeFriends } from "./dev-seed";

const ME = "0193c8a1-0000-7000-8000-000000000001";

it("seeds one friend training now and one with a finished PR workout, twice without duplicates", async () => {
  const db = expoSqliteDriver(fakeExpoDatabase(new DatabaseSync(":memory:")));
  const store = await SqliteSyncStore.open(db);
  const nowMs = Date.now();
  await store.transaction((tx) => seedFakeFriends(tx, ME, nowMs));
  await store.transaction((tx) => seedFakeFriends(tx, ME, nowMs));

  const { friends } = await store.read((d) =>
    readFriendsOverview(d, { nowMs }),
  );
  const [mira, jun] = friends;
  expect(friends).toHaveLength(2);
  expect(mira?.activity).toMatchObject({
    kind: "training_now",
    completedSetCount: 2,
  });
  expect(jun?.activity.kind).toBe("last_workout");
  expect(jun?.lastWorkout?.exercises.map((e) => e.completedSetCount)).toEqual([
    3, 2,
  ]);
  expect(jun?.lastWorkout?.prSets).toHaveLength(1);
  expect(jun?.trainedDays.filter(Boolean).length).toBeGreaterThanOrEqual(1);
});
