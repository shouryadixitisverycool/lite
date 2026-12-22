import { createUuidv7Generator, SqliteSyncStore } from "@lite/core";
import { getRandomBytes } from "expo-crypto";
import type { LocalDb } from "./app-store";
import { openAppDatabase } from "./open-database";

let opened: Promise<LocalDb> | null = null;

/**
 * One store per process. Android can restart the activity while JS keeps
 * running, e.g. when the font size changes, and the app then mounts again. A
 * second store on the same connection would run its transactions inside the
 * first one's.
 */
export function openLocalDb(): Promise<LocalDb> {
  opened ??= open().catch((e: unknown) => {
    opened = null;
    throw e;
  });
  return opened;
}

/** For tests, which bring a new database each. */
export function forgetLocalDb() {
  opened = null;
}

async function open(): Promise<LocalDb> {
  // RN 0.88 has no crypto.getRandomValues, so ids take their random bytes from expo-crypto.
  const newId = createUuidv7Generator({ getRandomBytes });
  const db = await openAppDatabase();
  const store = await SqliteSyncStore.open(db); // runs migrations
  return { store, db, newId };
}
