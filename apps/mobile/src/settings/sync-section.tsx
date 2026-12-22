import {
  clearSyncErrors,
  dismissSyncError,
  type SyncDiagnostics,
  type SyncErrorItem,
} from "@lite/core";
import { useRef, useState } from "react";
import { StyleSheet, View } from "react-native";
import { useAppStore } from "@/data/app-store";
import type { FigureSpec } from "@/stage/engine";
import { Haptic } from "@/ui/haptic";
import { Bar, Key, Sheet, T, useRoom } from "@/ui/kit";
import { Fact } from "./components";
import { confirmAction, notify } from "./confirm";
import { useEngineState, useMounted } from "./hooks";
import {
  agoLabel,
  entityLabel,
  plural,
  type SyncSummary,
  syncSummary,
} from "./logic";

export interface SyncState {
  summary: SyncSummary | null;
  syncing: boolean;
  /** Pulled down: the spinner shows for this one only. */
  manual: boolean;
  syncNow: () => void;
  /** The same news round your feet: whole when synced, beating while it talks, broken when stuck. */
  ring: NonNullable<FigureSpec["ring"]>;
}

/** Where sync is, for the row that says so and the ring you stand in. */
export function useSyncState(
  diag: SyncDiagnostics | null,
  refresh: () => Promise<void>,
): SyncState {
  const app = useAppStore();
  const mounted = useMounted();
  const { state, nowMs } = useEngineState();
  const [manual, setManual] = useState(false);
  const summary = diag && syncSummary(diag, state, nowMs, state.nextRetryAtMs);
  const syncing = manual || state.status === "syncing";
  const syncNow = () => {
    if (syncing) return;
    setManual(true);
    void app.sync.engine
      .requestCycle("manual_refresh")
      .catch(() => {})
      .then(() => (mounted.current ? refresh() : undefined))
      .finally(() => {
        if (!mounted.current) return;
        setManual(false);
        Haptic.click();
      });
  };
  return {
    summary,
    syncing,
    manual,
    syncNow,
    ring: {
      progress: summary?.tone === "ok" || syncing ? 1 : 0.62,
      tone: "ink",
      ...(syncing && { pulse: true }),
    },
  };
}

const TONE_ICON = {
  ok: "check",
  busy: "sync",
  waiting: "sync",
  error: "offline",
} as const;

/** One row that says where sync is. Pressing it syncs, like pulling down does. */
export function SyncSection({
  diag,
  refresh,
  sync,
}: {
  diag: SyncDiagnostics;
  refresh: () => Promise<void>;
  sync: SyncState;
}) {
  const { summary, syncing, syncNow } = sync;
  if (!summary) return null;
  return (
    <>
      <View accessibilityLiveRegion="polite">
        <Fact
          icon={TONE_ICON[summary.tone]}
          title={summary.title}
          sub={summary.detail}
          busy={syncing}
          alarm={summary.tone === "error"}
          hint="Syncs now"
          onPress={syncNow}
          right={
            <T as="small" tone="soft">
              Sync
            </T>
          }
        />
      </View>
      {diag.totalErrorCount > 0 && <SyncErrors diag={diag} refresh={refresh} />}
    </>
  );
}

/** The changes the server refused. */
function SyncErrors({
  diag,
  refresh,
}: {
  diag: SyncDiagnostics;
  refresh: () => Promise<void>;
}) {
  const room = useRoom();
  const app = useAppStore();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const mounted = useMounted();
  // A ref, so a second tap while the confirm is open doesn't stack another.
  const confirming = useRef(false);
  const title = `${plural(diag.totalErrorCount, "change")} couldn't sync`;

  const run = async (key: string, write: () => Promise<unknown>) => {
    if (busy) return;
    setBusy(key);
    try {
      await app.store.transaction(write);
    } catch (e) {
      if (mounted.current) notify("Couldn't update the list", String(e));
    }
    if (!mounted.current) return;
    await refresh();
    if (mounted.current) setBusy(null);
  };

  const dismiss = (error: SyncErrorItem) =>
    void run(error.id, () => dismissSyncError(app.db, { errorId: error.id }));

  const clearAll = async () => {
    if (busy || confirming.current) return;
    confirming.current = true;
    const ok = await confirmAction({
      title: "Clear all sync errors?",
      message:
        "This hides the messages. The changes stay on this phone as they are, and won't be sent again.",
      confirm: "Clear all",
      destructive: true,
    });
    confirming.current = false;
    if (ok && mounted.current) await run("all", () => clearSyncErrors(app.db));
  };

  return (
    <>
      <Fact
        icon="offline"
        alarm
        title={title}
        sub="Still on this phone"
        hint="Shows the details"
        onPress={() => setOpen(true)}
      />
      <Sheet visible={open} onClose={() => setOpen(false)} title={title}>
        <T tone="soft">
          The server refused these. Your data is still on this phone.
        </T>
        {diag.errors.map((e) => (
          <View
            key={e.id}
            style={[styles.error, { backgroundColor: room.pad }]}
          >
            <View style={styles.words}>
              <T as="num">{entityLabel(e.entity)}</T>
              <T>{e.message}</T>
              <T as="small" tone="soft">
                {agoLabel(e.createdAt, Date.now())}, {e.code}
              </T>
            </View>
            <Key
              icon="check"
              tone="bare"
              busy={busy === e.id}
              disabled={busy !== null && busy !== e.id}
              label={`Dismiss ${entityLabel(e.entity)} error: ${e.message}`}
              onPress={() => dismiss(e)}
            />
          </View>
        ))}
        {diag.totalErrorCount > diag.errors.length && (
          <T tone="soft">
            The newest {diag.errors.length} of {diag.totalErrorCount}.
          </T>
        )}
        <Bar
          label="Clear all"
          icon="trash"
          tone="danger"
          busy={busy === "all"}
          disabled={busy !== null && busy !== "all"}
          onPress={() => void clearAll()}
        />
      </Sheet>
    </>
  );
}

const styles = StyleSheet.create({
  words: { flex: 1, gap: 2 },
  error: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    borderRadius: 24,
    paddingLeft: 18,
    paddingRight: 8,
    paddingVertical: 12,
  },
});
