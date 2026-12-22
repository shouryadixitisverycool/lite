import {
  clearSyncErrors,
  dismissSyncError,
  type SyncDiagnostics,
  type SyncErrorItem,
} from "@lite/core";
import { useRef, useState } from "react";
import { Pressable, View } from "react-native";
import { useAppStore } from "@/data/app-store";
import { Glyph } from "@/iron/glyph";
import { IconButton, Pad, Slide } from "@/iron/kit";
import { Line } from "@/iron/parts";
import { Text, themedStyles, useColors } from "@/ui/theme";
import { confirmAction, notify } from "./confirm";
import { useEngineState, useMounted } from "./hooks";
import { agoLabel, entityLabel, plural, syncSummary } from "./logic";

/** Where sync is, a "Sync now" button, and the changes the server refused. */
export function SyncSection({
  diag,
  refresh,
}: {
  diag: SyncDiagnostics;
  refresh: () => Promise<void>;
}) {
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

  const ok = !syncing && summary.tone === "ok";
  return (
    <View>
      <Line
        glyph={ok ? "check" : summary.tone === "error" ? "alert" : "unplug"}
        label={summary.title}
        detail={ok ? null : summary.detail}
        right={
          <Pad
            glyph="sync"
            accessibilityLabel="Sync now"
            busy={syncing}
            onPress={syncNow}
          />
        }
      />
      {diag.totalErrorCount > 0 && <SyncErrors diag={diag} refresh={refresh} />}
    </View>
  );
}

function SyncErrors({
  diag,
  refresh,
}: {
  diag: SyncDiagnostics;
  refresh: () => Promise<void>;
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
      message: "They won't be sent again.",
      confirm: "Clear all",
      destructive: true,
    });
    confirming.current = false;
    if (ok && mounted.current) await run("all", () => clearSyncErrors(app.db));
  };

  return (
    <View>
      <Pressable
        onPress={() => setOpen((o) => !o)}
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        accessibilityLabel={title}
        style={styles.head}
      >
        <Glyph name="alert" size={28} color={c.error} />
        <Text style={styles.title}>{title}</Text>
        <Glyph name={open ? "up" : "down"} size={22} color={c.muted} />
      </Pressable>
      {open && (
        <View style={styles.list}>
          {diag.errors.map((e) => (
            <Slide
              key={e.id}
              left={{
                glyph: "trash",
                label: "Dismiss",
                onGo: () => dismiss(e),
              }}
            >
              <View style={styles.item}>
                <View style={styles.flex}>
                  <Text style={styles.entity}>
                    {entityLabel(e.entity)}
                    <Text style={styles.muted}>
                      {"  "}
                      {agoLabel(e.createdAt, Date.now())}
                    </Text>
                  </Text>
                  <Text style={styles.muted}>{e.message}</Text>
                </View>
                <IconButton
                  glyph="close"
                  size={20}
                  tone="muted"
                  label={`Dismiss ${entityLabel(e.entity)} error: ${e.message}`}
                  disabled={busy !== null}
                  onPress={() => dismiss(e)}
                />
              </View>
            </Slide>
          ))}
          {diag.totalErrorCount > diag.errors.length && (
            <Text style={styles.muted}>
              {diag.errors.length} of {diag.totalErrorCount}
            </Text>
          )}
          <Pad
            kind="danger"
            glyph="trash"
            label="Clear all"
            busy={busy === "all"}
            disabled={busy !== null && busy !== "all"}
            onPress={() => void clearAll()}
          />
        </View>
      )}
    </View>
  );
}

const useStyles = themedStyles((c) => ({
  flex: { flex: 1 },
  head: { minHeight: 60, flexDirection: "row", alignItems: "center", gap: 16 },
  title: { flex: 1, fontSize: 22, color: c.error },
  list: { gap: 10 },
  item: {
    minHeight: 60,
    borderRadius: 8,
    paddingLeft: 14,
    paddingVertical: 6,
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: c.surface,
  },
  entity: { fontSize: 20 },
  muted: { fontSize: 17, color: c.muted },
}));
