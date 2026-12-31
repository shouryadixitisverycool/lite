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
import { Text, themedStyles } from "@/ui/theme";
import { confirmAction } from "./confirm";
import { notifyFailure } from "./failure";
import { useEngineState, useMounted } from "./hooks";
import { agoLabel, entityLabel, plural, syncSummary } from "./logic";
import { Card } from "./page";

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

  return (
    <Card>
      <View style={styles.line}>
        <View style={styles.words} accessibilityLiveRegion="polite">
          <Text
            role="heading"
            style={summary.tone === "error" && !syncing && styles.wrong}
          >
            {summary.title}
          </Text>
          {summary.detail ? <Text role="small">{summary.detail}</Text> : null}
        </View>
        <Button
          label="Sync now"
          kind="secondary"
          busy={syncing}
          onPress={syncNow}
        />
      </View>
      {diag.totalErrorCount > 0 && <SyncErrors diag={diag} refresh={refresh} />}
    </Card>
  );
}

/** How many refused changes show before "Show more", so the rest of the page stays in reach. */
const FIRST = 5;

/** The server's message, or its code if the message is blank. */
const reason = (e: SyncErrorItem) => e.message.trim() || e.code;

function SyncErrors({
  diag,
  refresh,
}: {
  diag: SyncDiagnostics;
  refresh: () => Promise<void>;
}) {
  const styles = useStyles();
  const app = useAppStore();
  const [all, setAll] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const mounted = useMounted();
  // A ref, so a second tap while the confirm is open doesn't stack another.
  const confirming = useRef(false);
  const count = diag.totalErrorCount;
  const shown = all ? diag.errors : diag.errors.slice(0, FIRST);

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
    <View style={styles.refused}>
      <Text style={[styles.strong, styles.wrong]}>
        The server refused {plural(count, "change")}
      </Text>
      <Text role="small">
        {count === 1 ? "It's" : "They're"} still on this phone.
      </Text>
      {shown.map((e) => (
        <View key={e.id} style={styles.line}>
          <View style={styles.words}>
            <Text style={styles.strong}>
              {entityLabel(e.entity)}
              <Text role="small">
                {", "}
                {agoLabel(e.createdAt, Date.now())}
              </Text>
            </Text>
            <Text role="small">{reason(e)}</Text>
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
      {all && count > shown.length && (
        <Text role="small">
          Showing the newest {shown.length} of {groupDigits(count)}.
        </Text>
      )}
      {count > 1 && (
        <View style={styles.actions}>
          {diag.errors.length > shown.length && (
            <Button
              label="Show more"
              kind="plain"
              onPress={() => setAll(true)}
            />
          )}
          <Button
            label="Clear all"
            kind="plain"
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
  // Large text puts the button under the words.
  line: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
  },
  words: { flexGrow: 1, flexShrink: 1, flexBasis: 140, gap: 2 },
  strong: { fontWeight: "600" },
  wrong: { color: c.error },
  refused: { gap: 8 },
  actions: {
    flexDirection: "row",
    flexWrap: "wrap",
    justifyContent: "flex-end",
    gap: 8,
  },
}));
