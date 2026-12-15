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
import type { Session } from "@/account/client";
import { loadSession } from "@/account/session-store";
import { Onboarding } from "@/onboarding/onboarding";
import { createSetActions, type SetActions } from "@/workout/set-actions";
import { expoSqliteDriver } from "./expo-sqlite-driver";
import { reownLocalRows } from "./reown";

/** The local database, open before anyone signs in. */
export interface LocalDb {
  store: SqliteSyncStore;
  db: SqlDatabase;
  newId(): Uuid;
}

export interface AppStore extends LocalDb {
  session: Session;
  writer: LocalWriter;
  actions: SetActions;
  ownerId: Uuid;
}

async function openLocalDb(): Promise<LocalDb> {
  // RN 0.88 has no crypto.getRandomValues, so ids take their random bytes from expo-crypto.
  const newId = createUuidv7Generator({ getRandomBytes });
  const db = expoSqliteDriver(await openDatabaseAsync("lite.db"));
  const store = await SqliteSyncStore.open(db); // runs migrations
  return { store, db, newId };
}

async function openAppStore(
  local: LocalDb,
  session: Session,
): Promise<AppStore> {
  const ownerId = session.user.id;
  // Every launch, so rows from a build before sign-in move over even if the app died mid sign-in.
  await reownLocalRows(local.store, local.db, ownerId);
  const writer = createLocalWriter({ ownerId, generateId: local.newId });
  return {
    ...local,
    session,
    writer,
    actions: createSetActions({ writer, db: local.db }),
    ownerId,
  };
}

const AppStoreContext = createContext<AppStore | null>(null);

/**
 * Opens the local database and the saved session at launch. With no session it
 * shows onboarding; otherwise it renders the app once the store is ready.
 */
export function AppStoreProvider({ children }: { children: ReactNode }) {
  const [local, setLocal] = useState<LocalDb | null>(null);
  const [session, setSession] = useState<Session | null | undefined>(undefined);
  const [app, setApp] = useState<AppStore | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    Promise.all([openLocalDb(), loadSession()]).then(
      ([l, s]) => {
        setLocal(l);
        setSession(s);
      },
      (e: unknown) => setError(String(e)),
    );
  }, []);
  useEffect(() => {
    if (local && session)
      openAppStore(local, session).then(setApp, (e: unknown) =>
        setError(String(e)),
      );
  }, [local, session]);
  if (error) return <Text>Couldn't open the database: {error}</Text>;
  if (!local || session === undefined) return null;
  if (!session) return <Onboarding local={local} onDone={setSession} />;
  if (!app) return null;
  return <AppStoreContext value={app}>{children}</AppStoreContext>;
}

export function useAppStore(): AppStore {
  const app = use(AppStoreContext);
  if (!app) throw new Error("useAppStore outside AppStoreProvider");
  return app;
}
