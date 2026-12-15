import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, describe } from "vitest";
import { createNodeSqliteDriver, SqliteSyncStore } from "../index.ts";
import { defineRelaySuite } from "../watch/relay.suite.ts";
import type { RelayTestStore } from "../watch/test-helpers.ts";
import { inspectSqliteStore } from "./testing.ts";

const dir = mkdtempSync(join(tmpdir(), "lite-core-watch-"));
const open: { db: DatabaseSync; store: SqliteSyncStore }[] = [];
afterAll(() => {
  for (const { db, store } of open) {
    store.stopCheckpoints();
    if (db.isOpen) db.close();
  }
  rmSync(dir, { recursive: true, force: true });
});
let fileCounter = 0;

async function openStore(): Promise<RelayTestStore> {
  const db = new DatabaseSync(join(dir, `relay-${++fileCounter}.db`));
  const store = await SqliteSyncStore.open(createNodeSqliteDriver(db));
  open.push({ db, store });
  return inspectSqliteStore(store, db);
}

describe("WatchRelay on SqliteSyncStore", () => {
  defineRelaySuite(openStore);
});
