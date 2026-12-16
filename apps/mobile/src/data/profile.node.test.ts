import { DatabaseSync } from "node:sqlite";
import { createLocalWriter, SqliteSyncStore, type Uuid } from "@lite/core";
import { expect, it } from "vitest";
import { expoSqliteDriver } from "./expo-sqlite-driver";
import { fakeExpoDatabase } from "./fake-expo-database";
import { readWeightUnit } from "./profile";

const ME: Uuid = "0193c8a1-0000-7000-8000-000000000001";
const FRIEND: Uuid = "0193c8a1-0000-7000-8000-000000000002";

it("reads the unit onboarding saved, and kg before there's a profile", async () => {
  const db = expoSqliteDriver(fakeExpoDatabase(new DatabaseSync(":memory:")));
  const store = await SqliteSyncStore.open(db);
  const unit = (id: Uuid) => store.read((d) => readWeightUnit(d, id));

  expect(await unit(ME)).toBe("kg");

  const writer = createLocalWriter({
    ownerId: ME,
    generateId: () => "0193c8a1-0000-7000-8000-000000000099",
  });
  await store.transaction((tx) =>
    writer.patchProfile(tx, { displayName: "Sam", weightUnit: "lb" }),
  );
  expect(await unit(ME)).toBe("lb");
  expect(await unit(FRIEND)).toBe("kg");
});
