import {
  clearSyncErrors,
  dismissSyncError,
  type SyncDiagnostics,
  type SyncErrorItem,
} from "@lite/core";
import { useIsFocused } from "expo-router";
import { useEffect, useRef, useState } from "react";
import { AccessibilityInfo, type TextInstance, View } from "react-native";
import { useAppStore } from "@/data/app-store";
import { groupDigits } from "@/friends/stats";
import { Button } from "@/ui/button";
import { focusScreenReader } from "@/ui/screen-reader";
import { Text, themedStyles } from "@/ui/theme";
import { confirmAction } from "./confirm";
import { notifyFailure } from "./failure";
import { useEngineState, useMounted } from "./hooks";
import { Line } from "./line";
import { agoLabel, entityLabel, plural, syncSummary } from "./logic";

type Props = { diag: SyncDiagnostics; refresh: () => Promise<void> };

/** How sync is going, for the whole page, since it decides where the section goes. */
export function useSyncStatus({ diag, refresh }: Props) {
  const app = useAppStore();
  const mounted = useMounted();
  const { state, nowMs } = useEngineState();
  const [manual, setManual] = useState(false);
  const syncing = manual || state.status === "syncing";
  const now = syncSummary(
    diag,
    state.status === "syncing" ? { status: "idle", block: null } : state,
    nowMs,
    state.nextRetryAtMs,
  );
  // A retry doesn't say yet whether it works, so nothing moves until it's over.
  const [before, setBefore] = useState(now);
  if (
    !syncing &&
    (before.title !== now.title ||
      before.detail !== now.detail ||
      before.tone !== now.tone)
  )
    setBefore(now);
  const summary = syncing ? before : now;
  const trouble = summary.tone === "error" || diag.totalErrorCount > 0;

  // Sync moves to another card then, and a screen reader would lose its place.
  const titleRef = useRef<TextInstance>(null);
  // What you tapped that can move it.
  const tapped = useRef<"sync" | "list" | null>(null);
  const focused = useIsFocused();
  const was = useRef(trouble);
  const refused = diag.totalErrorCount;
  // "Synced" over changes that weren't would be untrue.
  const title =
    refused > 0 && summary.tone === "ok"
      ? "Everything else is synced"
      : summary.title;
  const words = [refused > 0 && refusedTitle(refused), title, summary.detail]
    .filter(Boolean)
    .join(". ");
  useEffect(() => {
    if (syncing) return;
    if (was.current !== trouble) {
      was.current = trouble;
      if (!focused) return;
      if (tapped.current) focusScreenReader(titleRef.current);
      else AccessibilityInfo.announceForAccessibility(words);
      tapped.current = null;
    } else if (tapped.current === "sync") tapped.current = null;
  });

  const syncNow = () => {
    if (syncing) return;
    tapped.current = "sync";
    setManual(true);
    void app.sync.engine
      .requestCycle("manual_refresh")
      .catch(() => {})
      .then(() => (mounted.current ? refresh() : undefined))
      .finally(() => {
        if (mounted.current) setManual(false);
      });
  };
  return {
    summary,
    syncing,
    syncNow,
    /** Sync stopped, or the server refused something. */
    trouble,
    title,
    titleRef,
    /** Call it before the last refused change goes, which moves it too. */
    emptying: () => {
      tapped.current = "list";
    },
  };
}

/** How sync is going in one line, with "Sync now", and the changes the server refused. */
export function SyncSection({
  diag,
  refresh,
  status: { summary, syncing, syncNow, title, titleRef, emptying },
}: Props & { status: ReturnType<typeof useSyncStatus> }) {
  const styles = useStyles();
  const refused = diag.totalErrorCount > 0;
  return (
    <View style={styles.section}>
      <Line
        title={syncing ? "Syncing" : title}
        // The old reason may not hold any more, but its room stays.
        detail={summary.detail}
        detailGone={syncing && summary.tone === "error"}
        live
        titleRef={titleRef}
        wrong={summary.tone === "error" && !syncing}
      >
        <Button
          label="Sync now"
          kind="plain"
          busy={syncing}
          onPress={syncNow}
        />
      </Line>
      {refused && (
        <SyncErrors diag={diag} refresh={refresh} emptying={emptying} />
      )}
    </View>
  );
}

/** How many refused changes show before "Show more", so the rest of the page stays in reach. */
const FIRST = 5;

const refusedTitle = (count: number) =>
  `The server refused ${plural(count, "change")}`;

/** The server's message, or its code if the message is blank. */
const reason = (e: SyncErrorItem) => e.message.trim() || e.code;

function SyncErrors({
  diag,
  refresh,
  emptying,
}: Props & { emptying: () => void }) {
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
    if (key === "all" || count === 1) emptying();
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
      <View>
        <Text style={styles.wrong}>{refusedTitle(count)}</Text>
        <Text role="small">
          {count === 1 ? "It's" : "They're"} still on this phone.
        </Text>
      </View>
      {shown.map((e) => (
        <Line
          key={e.id}
          title={`${entityLabel(e.entity)}, ${agoLabel(e.createdAt, Date.now())}`}
          detail={reason(e)}
          strong={false}
        >
          <Button
            label="Dismiss"
            kind="plain"
            busy={busy === e.id}
            disabled={busy !== null && busy !== e.id}
            accessibilityLabel={`Dismiss ${entityLabel(e.entity)} error: ${reason(e)}`}
            onPress={() => dismiss(e)}
          />
        </Line>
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
  section: { gap: 12 },
  wrong: { fontWeight: "600", color: c.error },
  refused: { gap: 8 },
  // A plain button's label lines up with the words above it.
  actions: {
    marginHorizontal: -12,
    flexDirection: "row",
    flexWrap: "wrap",
    justifyContent: "flex-end",
    gap: 8,
  },
}));
