import { DatabaseSync } from "node:sqlite";
import {
  createLocalWriter,
  readFriendsOverview,
  SqliteSyncStore,
  type Uuid,
} from "@lite/core";
import { expect, it } from "vitest";
import {
  countPendingChanges,
  readSyncedUserId,
  sameOwner,
  wipeLocalData,
} from "./account-switch";
import { expoSqliteDriver } from "./expo-sqlite-driver";
import { fakeExpoDatabase } from "./fake-expo-database";

const ME: Uuid = "0193c8a1-0000-7000-8000-000000000001";
let n = 0;
const nextId = (): Uuid =>
  `0193c8a1-0000-7000-8000-${String(++n + 100).padStart(12, "0")}`;

it("counts unsynced changes, then wipes every row and the sync state", async () => {
  const db = expoSqliteDriver(fakeExpoDatabase(new DatabaseSync(":memory:")));
  const store = await SqliteSyncStore.open(db);
  const writer = createLocalWriter({ ownerId: ME, generateId: nextId });

  await store.transaction(async (tx) => {
    await writer.createWorkout(tx, nextId(), {
      title: "W",
      startedAt: "2026-12-16T09:00:00.000Z",
    });
    await writer.patchProfile(tx, { displayName: "Sam", weightUnit: "lb" });
    await tx.setMetadata({ cursor: "c1" });
  });
  expect(await store.read(countPendingChanges)).toBe(2);

  await wipeLocalData(store, db);

  expect(await store.read(countPendingChanges)).toBe(0);
  const left = await store.read(async (d) => ({
    workouts: await d.get<{ n: number }>("SELECT COUNT(*) AS n FROM workouts"),
    profiles: await d.get<{ n: number }>("SELECT COUNT(*) AS n FROM profiles"),
  }));
  expect(left.workouts?.n).toBe(0);
  expect(left.profiles?.n).toBe(0);
  const meta = await store.transaction((tx) => tx.getMetadata());
  expect(meta.cursor).toBeNull();
  // The store still works after the wipe.
  await store.read((d) => readFriendsOverview(d, { nowMs: Date.now() }));
});

it("reads the user the last pull ran as", async () => {
  const db = expoSqliteDriver(fakeExpoDatabase(new DatabaseSync(":memory:")));
  const store = await SqliteSyncStore.open(db);
  expect(await store.read(readSyncedUserId)).toBeNull();
  await store.transaction((tx) =>
    tx.setMetadata({
      owners: [
        { userId: ME, self: true, displayName: "Sam", friendsSince: null },
        {
          userId: nextId(),
          self: false,
          displayName: "Kai",
          friendsSince: null,
        },
      ],
    }),
  );
  expect(await store.read(readSyncedUserId)).toBe(ME);
});

it("treats another user or another server as a different owner", () => {
  const a = { userId: ME, serverUrl: "https://lite.example.com" };
  expect(sameOwner(a, { ...a })).toBe(true);
  expect(sameOwner(a, { ...a, userId: nextId() })).toBe(false);
  expect(sameOwner(a, { ...a, serverUrl: "https://other.example.com" })).toBe(
    false,
  );
});

it("treats case and a trailing slash in the server URL as the same server", () => {
  const a = { userId: ME, serverUrl: "https://lite.example.com" };
  expect(sameOwner(a, { ...a, serverUrl: "HTTPS://LITE.example.com/" })).toBe(
    true,
  );
  expect(
    sameOwner(
      { ...a, serverUrl: "https://lite.example.com/Lite" },
      { ...a, serverUrl: "https://lite.example.com/lite" },
    ),
  ).toBe(false);
});
