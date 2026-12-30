import {
  clearSyncErrors,
  dismissSyncError,
  type SyncDiagnostics,
  type SyncErrorItem,
} from "@lite/core";
import { useRef, useState } from "react";
import { View } from "react-native";
import { useAppStore } from "@/data/app-store";
import { groupDigits } from "@/friends/stats";
import { Button } from "@/ui/button";
import { Icon } from "@/ui/icon";
import { useLargeText } from "@/ui/large-text";
import { Pressable } from "@/ui/pressable";
import { Text, themedStyles } from "@/ui/theme";
import { Block, Divider, Section, StatusDot } from "./components";
import { confirmAction } from "./confirm";
import { notifyFailure } from "./failure";
import { useEngineState, useMounted } from "./hooks";
import { agoLabel, entityLabel, plural, syncSummary } from "./logic";

/** Where sync is, a "Sync now" button, and the changes the server refused. */
export function SyncSection({
  diag,
  refresh,
  openErrors = false,
}: {
  diag: SyncDiagnostics;
  refresh: () => Promise<void>;
  /** Start with the refused changes shown. */
  openErrors?: boolean;
}) {
  const styles = useStyles();
  const app = useAppStore();
  const mounted = useMounted();
  const { state, nowMs } = useEngineState();
  const [manual, setManual] = useState(false);
  // Large text leaves the words no room beside Sync now.
  const stacked = useLargeText();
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

  return (
    <Section title="Sync">
      <Block>
        <View style={[styles.statusRow, stacked && styles.stacked]}>
          <View
            style={[styles.statusMain, stacked && styles.statusMainStacked]}
          >
            <StatusDot tone={syncing ? "busy" : summary.tone} />
            <View style={styles.statusText} accessibilityLiveRegion="polite">
              <Text style={styles.statusTitle}>{summary.title}</Text>
              {summary.detail ? (
                <Text style={styles.muted}>{summary.detail}</Text>
              ) : null}
            </View>
          </View>
          <Button
            label="Sync now"
            kind="secondary"
            busy={syncing}
            onPress={syncNow}
          />
        </View>
      </Block>
      {diag.totalErrorCount > 0 && (
        <>
          <Divider />
          <SyncErrors
            diag={diag}
            refresh={refresh}
            initiallyOpen={openErrors}
          />
        </>
      )}
    </Section>
  );
}

/** The server's message, or its code if the message is blank. */
const reason = (e: SyncErrorItem) => e.message.trim() || e.code;

function SyncErrors({
  diag,
  refresh,
  initiallyOpen,
}: {
  diag: SyncDiagnostics;
  refresh: () => Promise<void>;
  initiallyOpen: boolean;
}) {
  const styles = useStyles();
  const app = useAppStore();
  // Large text leaves the words no room beside Dismiss.
  const stacked = useLargeText();
  const [open, setOpen] = useState(initiallyOpen);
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
      if (mounted.current) notifyFailure("Couldn't update the list", e);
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
      title: "Clear all these messages?",
      message: "The changes stay on this phone, and won't be sent again.",
      confirm: "Clear all",
      destructive: true,
    });
    confirming.current = false;
    if (ok && mounted.current) await run("all", () => clearSyncErrors(app.db));
  };

  return (
    <Block>
      <Pressable
        haptic="tap"
        feedback="dim"
        onPress={() => setOpen((o) => !o)}
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        accessibilityLabel={title}
        accessibilityHint={open ? "Hides the details" : "Shows the details"}
        style={styles.errorHeader}
      >
        <View style={styles.errorBadge}>
          <Icon name="priority_high" size="small" color="onPrimary" />
        </View>
        <View style={styles.statusText}>
          <Text style={styles.errorTitle}>{title}</Text>
          <Text style={styles.muted}>
            The server refused them. Your data is still on this phone.
          </Text>
        </View>
        <Icon
          name={open ? "keyboard_arrow_up" : "keyboard_arrow_down"}
          color="muted"
        />
      </Pressable>
      {open && (
        <View style={styles.errorList}>
          {diag.errors.map((e) => (
            <View
              key={e.id}
              style={[styles.errorItem, stacked && styles.stacked]}
            >
              <View style={stacked ? styles.stackedText : styles.statusText}>
                <Text style={styles.errorEntity}>
                  {entityLabel(e.entity)}
                  <Text style={styles.muted}>
                    {", "}
                    {agoLabel(e.createdAt, Date.now())}
                  </Text>
                </Text>
                <Text style={styles.errorMessage}>{reason(e)}</Text>
              </View>
              <Button
                label="Dismiss"
                kind="plain"
                busy={busy === e.id}
                disabled={busy !== null && busy !== e.id}
                accessibilityLabel={`Dismiss ${entityLabel(e.entity)} error: ${reason(e)}`}
                onPress={() => dismiss(e)}
              />
            </View>
          ))}
          {diag.totalErrorCount > diag.errors.length && (
            <Text style={styles.muted}>
              Showing the newest {diag.errors.length} of{" "}
              {groupDigits(diag.totalErrorCount)}.
            </Text>
          )}
          <View style={styles.clearRow}>
            <Button
              label="Clear all"
              kind="danger"
              busy={busy === "all"}
              disabled={busy !== null && busy !== "all"}
              onPress={() => void clearAll()}
            />
          </View>
        </View>
      )}
    </Block>
  );
}

const useStyles = themedStyles((c) => ({
  statusRow: { flexDirection: "row", alignItems: "center", gap: 12 },
  statusMain: { flex: 1, flexDirection: "row", alignItems: "center", gap: 12 },
  statusMainStacked: { flex: 0, alignSelf: "stretch" },
  statusText: { flex: 1, gap: 2 },
  statusTitle: { fontSize: 16, fontWeight: "600" },
  muted: { fontSize: 13, color: c.muted },
  errorHeader: { flexDirection: "row", alignItems: "center", gap: 12 },
  errorBadge: {
    width: 24,
    height: 24,
    borderRadius: 8,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: c.error,
  },
  errorTitle: { fontSize: 16, fontWeight: "600", color: c.error },
  errorList: { gap: 10 },
  errorItem: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    padding: 12,
    borderRadius: 8,
    backgroundColor: c.background,
  },
  stacked: { flexDirection: "column", alignItems: "flex-end" },
  stackedText: { alignSelf: "stretch", gap: 2 },
  errorEntity: { fontSize: 16, fontWeight: "600" },
  errorMessage: { fontSize: 14 },
  clearRow: { flexDirection: "row", justifyContent: "flex-end" },
}));
