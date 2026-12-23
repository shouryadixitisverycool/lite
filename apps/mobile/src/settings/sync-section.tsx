import {
  clearSyncErrors,
  dismissSyncError,
  type SyncDiagnostics,
  type SyncErrorItem,
} from "@lite/core";
import { type ReactNode, useRef, useState } from "react";
import { Pressable, View } from "react-native";
import { useAppStore } from "@/data/app-store";
import { Glyph } from "@/space/glyph";
import { Key } from "@/space/key";
import { Text, themedStyles, useColors } from "@/ui/theme";
import { confirmAction, notify } from "./confirm";
import { useEngineState, useMounted } from "./hooks";
import { agoLabel, entityLabel, plural, syncSummary } from "./logic";
import { Landing } from "./masses";

/** Where sync is, a "Sync now" button, and the changes the server refused. */
export function SyncSection({
  diag,
  refresh,
}: {
  diag: SyncDiagnostics;
  refresh: () => Promise<void>;
}) {
  const styles = useStyles();
  const app = useAppStore();
  const mounted = useMounted();
  const { state, nowMs } = useEngineState();
  const [manual, setManual] = useState(false);
  const summary = syncSummary(diag, state, nowMs, state.nextRetryAtMs);
  const syncing = manual || state.status === "syncing";

  const syncNow = () => {
    if (syncing) return;
    setManual(true);
    void app.sync.engine
      .requestCycle("manual_refresh")
      .catch(() => {})
      .then(() => (mounted.current ? refresh() : undefined))
      .finally(() => {
        if (mounted.current) setManual(false);
      });
  };

  const tone = syncing ? "busy" : summary.tone;
  const now = (
    <Key glyph="sync" busy={syncing} onPress={syncNow} a11y="Sync now" />
  );
  // "Synced" next to a change the server refused would be two answers.
  if (summary.tone === "ok" && diag.totalErrorCount > 0)
    return <SyncErrors diag={diag} refresh={refresh} action={now} />;
  return (
    <View style={styles.block}>
      <View style={styles.row}>
        <Landing waiting={diag.pendingOutboxCount} tone={tone} />
        <View style={styles.grow} accessibilityLiveRegion="polite">
          <Text style={styles.title}>{summary.title}</Text>
          {/* A healthy sync has nothing to add. */}
          {summary.detail && tone !== "ok" ? (
            <Text style={styles.muted}>{summary.detail}</Text>
          ) : null}
        </View>
        {now}
      </View>
      {diag.totalErrorCount > 0 && <SyncErrors diag={diag} refresh={refresh} />}
    </View>
  );
}

function SyncErrors({
  diag,
  refresh,
  action,
}: {
  diag: SyncDiagnostics;
  refresh: () => Promise<void>;
  action?: ReactNode;
}) {
  const styles = useStyles();
  const c = useColors();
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
      message: "The changes stay on this phone and won't be sent again.",
      confirm: "Clear all",
      destructive: true,
    });
    confirming.current = false;
    if (ok && mounted.current) await run("all", () => clearSyncErrors(app.db));
  };

  return (
    <View style={styles.block}>
      <View style={styles.row}>
        <Pressable
          onPress={() => setOpen((o) => !o)}
          accessibilityRole="button"
          accessibilityState={{ expanded: open }}
          accessibilityLabel={title}
          style={[styles.row, styles.grow]}
        >
          <Landing waiting={diag.totalErrorCount} tone="error" />
          <Text style={[styles.title, styles.grow, { color: c.error }]}>
            {title}
          </Text>
          <Glyph name={open ? "up" : "down"} size={22} />
        </Pressable>
        {action}
      </View>
      {open && (
        <>
          {diag.errors.map((e) => (
            <View key={e.id} style={styles.row}>
              <View style={styles.grow}>
                <Text style={styles.title}>
                  {entityLabel(e.entity)}{" "}
                  <Text style={styles.muted}>
                    {agoLabel(e.createdAt, Date.now())}
                  </Text>
                </Text>
                <Text style={styles.muted}>{e.message}</Text>
              </View>
              <Key
                glyph="close"
                size={44}
                busy={busy === e.id}
                disabled={busy !== null && busy !== e.id}
                a11y={`Dismiss ${entityLabel(e.entity)} error: ${e.message}`}
                onPress={() => dismiss(e)}
              />
            </View>
          ))}
          {diag.totalErrorCount > diag.errors.length && (
            <Text style={styles.muted}>
              {diag.errors.length} of {diag.totalErrorCount}
            </Text>
          )}
          <Key
            glyph="trash"
            label="Clear all"
            tone="danger"
            busy={busy === "all"}
            disabled={busy !== null && busy !== "all"}
            onPress={() => void clearAll()}
          />
        </>
      )}
    </View>
  );
}

const useStyles = themedStyles((c) => ({
  block: { gap: 10 },
  grow: { flex: 1 },
  row: { flexDirection: "row", alignItems: "center", gap: 14, minHeight: 56 },
  title: { fontSize: 22, lineHeight: 25, fontWeight: "600" },
  muted: { fontSize: 17, lineHeight: 21, color: c.muted },
}));
