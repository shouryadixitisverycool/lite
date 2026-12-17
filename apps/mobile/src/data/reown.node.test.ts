import { DatabaseSync } from "node:sqlite";
import { createLocalWriter, SqliteSyncStore, type Uuid } from "@lite/core";
import { expect, it } from "vitest";
import { readActiveWorkout } from "../workout/read-workout";
import { expoSqliteDriver } from "./expo-sqlite-driver";
import { fakeExpoDatabase } from "./fake-expo-database";
import { LOCAL_OWNER_ID, reownLocalRows } from "./reown";

const ME: Uuid = "0193c8a1-0000-7000-8000-000000000001";
const FRIEND: Uuid = "0193c8a1-0000-7000-8000-000000000002";
let n = 0;
const nextId = (): Uuid =>
  `0193c8a1-0000-7000-8000-${String(++n + 100).padStart(12, "0")}`;

it("gives a workout logged before sign-in to the signed-in user, and leaves friends' rows alone", async () => {
  const db = expoSqliteDriver(fakeExpoDatabase(new DatabaseSync(":memory:")));
  const store = await SqliteSyncStore.open(db);
  const writeAs = (ownerId: Uuid) =>
    createLocalWriter({ ownerId, generateId: nextId });

  const workoutId = nextId();
  await store.transaction(async (tx) => {
    const w = writeAs(LOCAL_OWNER_ID);
    await w.createWorkout(tx, workoutId, {
      title: "Before sign-in",
      startedAt: new Date().toISOString(),
    });
    await w.createEntry(tx, nextId(), {
      workoutId,
      exerciseId: nextId(),
      position: 0,
    });
    await writeAs(FRIEND).createWorkout(tx, nextId(), {
      title: "Friend's",
      startedAt: new Date().toISOString(),
    });
  });
  const outboxBefore = await db.all("SELECT * FROM outbox ORDER BY seq");

  await reownLocalRows(store, db, ME);

  const mine = await store.read((d) => readActiveWorkout(d, ME));
  expect(mine?.id).toBe(workoutId);
  expect(mine?.entries).toHaveLength(1);
  expect(
    await store.read((d) => readActiveWorkout(d, LOCAL_OWNER_ID)),
  ).toBeNull();
  expect(
    await db.all("SELECT owner_id FROM known_owners ORDER BY owner_id"),
  ).toEqual([{ owner_id: ME }, { owner_id: FRIEND }]);
  // The queued creates still push, now under the signed-in user's token.
  expect(await db.all("SELECT * FROM outbox ORDER BY seq")).toEqual(
    outboxBefore,
  );
});
