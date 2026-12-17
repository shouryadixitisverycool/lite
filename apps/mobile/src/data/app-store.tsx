import {
  createLocalWriter,
  createUuidv7Generator,
  type LocalWriter,
  type SqlDatabase,
  SqliteSyncStore,
  type Uuid,
} from "@lite/core";
import { getRandomBytes } from "expo-crypto";
import { openDatabaseAsync } from "expo-sqlite";
import { createContext, type ReactNode, use, useEffect, useState } from "react";
import { Text } from "react-native";
import { createSetActions, type SetActions } from "@/workout/set-actions";
import { expoSqliteDriver } from "./expo-sqlite-driver";

// shortcut: one fixed owner until sign-in (item 8) gives the real user id. Rows logged before then keep this owner, so item 8 must re-own or drop them.
export const LOCAL_OWNER_ID: Uuid = "00000000-0000-7000-8000-000000000001";

export interface AppStore {
  store: SqliteSyncStore;
  db: SqlDatabase;
  writer: LocalWriter;
  actions: SetActions;
  ownerId: Uuid;
  newId(): Uuid;
}

async function openAppStore(): Promise<AppStore> {
  // RN 0.88 has no crypto.getRandomValues, so ids take their random bytes from expo-crypto.
  const newId = createUuidv7Generator({ getRandomBytes });
  const db = expoSqliteDriver(await openDatabaseAsync("lite.db"));
  const store = await SqliteSyncStore.open(db); // runs migrations
  const writer = createLocalWriter({
    ownerId: LOCAL_OWNER_ID,
    generateId: newId,
  });
  return {
    store,
    db,
    writer,
    actions: createSetActions({ writer, db }),
    ownerId: LOCAL_OWNER_ID,
    newId,
  };
}

const AppStoreContext = createContext<AppStore | null>(null);

/** Opens the local database once at launch and renders nothing until it's ready. */
export function AppStoreProvider({ children }: { children: ReactNode }) {
  const [app, setApp] = useState<AppStore | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    openAppStore().then(setApp, (e: unknown) => setError(String(e)));
  }, []);
  if (error) return <Text>Couldn't open the database: {error}</Text>;
  if (!app) return null;
  return <AppStoreContext value={app}>{children}</AppStoreContext>;
}

export function useAppStore(): AppStore {
  const app = use(AppStoreContext);
  if (!app) throw new Error("useAppStore outside AppStoreProvider");
  return app;
}
