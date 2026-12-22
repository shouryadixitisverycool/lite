import { DatabaseSync } from "node:sqlite";
import { beforeEach, expect, it, vi } from "vitest";
import { expoSqliteDriver } from "./expo-sqlite-driver";
import { fakeExpoDatabase } from "./fake-expo-database";
import { forgetLocalDb, openLocalDb } from "./local-db";
import { openAppDatabase } from "./open-database";

vi.mock("expo-crypto", () => ({
  getRandomBytes: (n: number) => crypto.getRandomValues(new Uint8Array(n)),
}));
vi.mock("./open-database", () => ({ openAppDatabase: vi.fn() }));

beforeEach(() => {
  forgetLocalDb();
  // Like expo-sqlite: every open of the same file shares one native connection.
  const connection = new DatabaseSync(":memory:");
  vi.mocked(openAppDatabase).mockImplementation(async () =>
    expoSqliteDriver(fakeExpoDatabase(connection)),
  );
});

it("gives a second mount the same store, so their transactions queue", async () => {
  const [first, second] = await Promise.all([openLocalDb(), openLocalDb()]);
  const write = (ms: number) => async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  };
  await Promise.all([
    first.store.transaction(write(5)),
    second.store.transaction(write(0)),
  ]);
  expect(second.store).toBe(first.store);
});

it("tries again after an open that failed", async () => {
  vi.mocked(openAppDatabase).mockRejectedValueOnce(new Error("disk full"));
  await expect(openLocalDb()).rejects.toThrow("disk full");
  expect((await openLocalDb()).store).toBeTruthy();
});
