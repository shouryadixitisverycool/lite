import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, describe } from "vitest";
import { createNodeSqliteDriver } from "../sqlite/node-driver.ts";
import { SqliteSyncStore } from "../sqlite/sqlite-store.ts";
import { inspectSqliteStore } from "../sqlite/testing.ts";
import type { EngineSuiteStore } from "../sync/engine.suite.ts";
import { defineImportSuite } from "./import.suite.ts";

const dir = mkdtempSync(join(tmpdir(), "lite-core-import-"));
const connections = new Map<EngineSuiteStore, DatabaseSync>();
afterAll(() => {
  for (const db of connections.values()) {
    if (db.isOpen) db.close();
  }
  rmSync(dir, { recursive: true, force: true });
});
let fileCounter = 0;
const nextPath = () => join(dir, `import-${++fileCounter}.db`);

async function openAt(path: string): Promise<EngineSuiteStore> {
  const db = new DatabaseSync(path);
  const store = await SqliteSyncStore.open(createNodeSqliteDriver(db));
  const inspected = inspectSqliteStore(store, db);
  connections.set(inspected, db);
  return inspected;
}

describe("Hevy import on SqliteSyncStore", () => {
  defineImportSuite({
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
