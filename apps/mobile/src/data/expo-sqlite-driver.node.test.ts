import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { SqliteSyncStore } from "@lite/core";
import { afterAll, describe } from "vitest";
import { inspectSqliteStore } from "../../../../packages/core/src/sqlite/testing.ts";
import {
  defineEngineSuite,
  type EngineSuiteStore,
} from "../../../../packages/core/src/sync/engine.suite.ts";
import { expoSqliteDriver } from "./expo-sqlite-driver";
import { fakeExpoDatabase } from "./fake-expo-database";

const dir = mkdtempSync(join(tmpdir(), "lite-mobile-sqlite-"));
const connections = new Map<EngineSuiteStore, DatabaseSync>();
afterAll(() => {
  for (const db of connections.values()) if (db.isOpen) db.close();
  rmSync(dir, { recursive: true, force: true });
});
let fileCounter = 0;
const nextPath = () => join(dir, `store-${++fileCounter}.db`);

async function openAt(path: string) {
  const db = new DatabaseSync(path);
  const store = await SqliteSyncStore.open(
    expoSqliteDriver(fakeExpoDatabase(db)),
  );
  const inspected = inspectSqliteStore(store, db);
  connections.set(inspected, db);
  return inspected;
}

// The same scenarios core runs against SqliteSyncStore, with every statement going through the app's adapter.
describe("SqliteSyncStore through the expo-sqlite adapter", () => {
  defineEngineSuite({
    create: () => openAt(nextPath()),
    restart: async (store) => {
      const db = connections.get(store);
      if (!db) throw new Error("unknown store");
      const copy = nextPath();
      db.exec(`VACUUM INTO '${copy}'`);
      return openAt(copy);
    },
  });
});
