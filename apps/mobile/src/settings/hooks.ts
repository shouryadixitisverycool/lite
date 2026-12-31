import {
  readSyncDiagnostics,
  type SqlDatabase,
  type SyncEngineState,
} from "@lite/core";
import { useCallback, useEffect, useRef, useState } from "react";
import type { AccountDevice } from "@/account/client";
import { useAppStore } from "@/data/app-store";
import { useFocusedRead } from "@/friends/use-focused-read";
import { accountApi } from "./account-api";
import { sortDevices } from "./logic";
import { seedSettingsPreview } from "./preview";

/** Sync diagnostics and the profile, re-read on focus and after every sync cycle. */
export function useSyncDiagnostics() {
  const app = useAppStore();
  const read = useCallback(
    (db: SqlDatabase) => readSyncDiagnostics(db, { ownerId: app.ownerId }),
    [app.ownerId],
  );
  const { data: diag, refresh } = useFocusedRead(read, {
    errorTitle: "Couldn't read sync status",
  });
  // Dev-only: the web preview has no server, so it pretends the first sync happened.
  useEffect(() => {
    void seedSettingsPreview(app).then((seeded) => {
      if (seeded) void refresh();
    });
  }, [app, refresh]);
  // Empty when a setting was changed before the first sync brought the name.
  const savedName = diag?.profile?.displayName || null;
  return { diag, savedName, refresh };
}

/**
 * The sync engine's state, updated on every engine event. Ticks once a second
 * while it waits out a backoff, so the retry countdown moves.
 */
export function useEngineState(): { state: SyncEngineState; nowMs: number } {
  const app = useAppStore();
  const engine = app.sync.engine;
  const [snapshot, setSnapshot] = useState(() => ({
    state: engine.getState(),
    nowMs: Date.now(),
  }));
  useEffect(() => {
    const update = () =>
      setSnapshot({ state: engine.getState(), nowMs: Date.now() });
    update();
    return engine.subscribe(update);
  }, [engine]);
  const backoff = snapshot.state.status === "backoff";
  useEffect(() => {
    if (!backoff) return;
    const timer = setInterval(
      () => setSnapshot({ state: engine.getState(), nowMs: Date.now() }),
      1000,
    );
    return () => clearInterval(timer);
  }, [backoff, engine]);
  return snapshot;
}

/** True while the component is mounted, for async work that finishes after leaving. */
export function useMounted() {
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  return mounted;
}

export type DevicesState =
  | { kind: "loading" }
  | { kind: "error"; message: string }
  | { kind: "ready"; devices: AccountDevice[] };

/** The account's signed-in devices from the server, this one first, then most recently seen. */
export function useDevices() {
  const app = useAppStore();
  const [state, setState] = useState<DevicesState>({ kind: "loading" });
  const mounted = useMounted();
  const session = app.session;
  const load = useCallback(() => {
    setState({ kind: "loading" });
    void accountApi(session)
      .listDevices()
      .then((r) => {
        if (!mounted.current) return;
        setState(
          r.ok
            ? {
                kind: "ready",
                devices: sortDevices(r.devices, session.deviceId),
              }
            : { kind: "error", message: r.message },
        );
      });
  }, [session, mounted]);
  useEffect(load, [load]);
  const remove = useCallback((id: string) => {
    setState((s) =>
      s.kind === "ready"
        ? { kind: "ready", devices: s.devices.filter((d) => d.id !== id) }
        : s,
    );
  }, []);
  return { state, reload: load, remove };
}
