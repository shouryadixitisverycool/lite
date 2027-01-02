import {
  clearSyncErrors,
  dismissSyncError,
  type SyncDiagnostics,
  type SyncErrorItem,
} from "@lite/core";
import { useIsFocused } from "expo-router";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { AccessibilityInfo, type TextInstance, View } from "react-native";
import { useAppStore } from "@/data/app-store";
import { groupDigits } from "@/friends/stats";
import { CONNECTION_MS } from "@/sync/connection";
import { connectionHeard } from "@/sync/use-connection";
import { useConnectionAction } from "@/sync/use-connection-action";
import { Button } from "@/ui/button";
import { focusScreenReader } from "@/ui/screen-reader";
import { Text, themedStyles } from "@/ui/theme";
import { confirmAction } from "./confirm";
import { notifyFailure } from "./failure";
import { useEngineState, useMounted } from "./hooks";
import { Line } from "./line";
import { agoLabel, entityLabel, refusedTitle } from "./logic";
import { syncSummary } from "./sync-summary";

type Props = { diag: SyncDiagnostics; refresh: () => Promise<void> };

/** What the connection shows can be this much later than the sync that changed it. */
const ANSWER_MS = 4_000;

/** How sync is going, for the whole page, since it decides where the section goes. */
export function useSyncStatus({ diag, refresh }: Props) {
  const app = useAppStore();
  const mounted = useMounted();
  const { state, nowMs } = useEngineState();
  const [manual, setManual] = useState(false);
  const { connection } = app.sync;
  const shown = useSyncExternalStore(connection.subscribe, connection.get);
  const now = syncSummary(diag, state, shown, nowMs);
  // With a server that never answers, a sync runs nearly all the time. The reason stays then.
  const syncing = manual || (state.status === "syncing" && now.icon === null);
  // A sync doesn't say yet whether it works, so nothing moves until it's over.
  const [before, setBefore] = useState(now);
  if (
    !syncing &&
    (before.title !== now.title ||
      before.detail !== now.detail ||
      before.tone !== now.tone)
  )
    setBefore(now);
  const summary = syncing ? before : now;
  const trouble = summary.icon !== null || diag.totalErrorCount > 0;

  // Sync moves to another card then, and a screen reader would lose its place.
  const titleRef = useRef<TextInstance>(null);
  /** Until when a move is the answer to your tap. */
  const yoursUntil = useRef(0);
  const taps = useRef(0);
  const focused = useIsFocused();
  const refused = diag.totalErrorCount;
  // "Synced" over changes that weren't would be untrue.
  const title =
    refused > 0 && summary.tone === "ok"
      ? "Everything else is synced"
      : summary.title;
  const words = [refused > 0 && refusedTitle(refused), title, summary.detail]
    .filter(Boolean)
    .join(". ");
  const was = useRef({ trouble, refused });
  useEffect(() => {
    // Only you can clear these, and the button you tapped went with them.
    const cleared = was.current.refused > 0 && refused === 0;
    was.current.refused = refused;
    if (syncing && !cleared) return;
    const moved = was.current.trouble !== trouble;
    was.current.trouble = trouble;
    const yours = performance.now() < yoursUntil.current || cleared;
    // The sync that's still running may move it again, away from where you are.
    if (syncing) yoursUntil.current = Number.POSITIVE_INFINITY;
    else if (moved) yoursUntil.current = 0;
    else
      yoursUntil.current = Math.min(
        yoursUntil.current,
        performance.now() + ANSWER_MS,
      );
    if (!focused) return;
    // The line here says it, so Settings needn't.
    if (!syncing) connectionHeard(shown);
    if (!moved && !cleared) return;
    if (yours) focusScreenReader(titleRef);
    else AccessibilityInfo.announceForAccessibility(words);
  });

  const syncNow = () => {
    if (syncing) return;
    yoursUntil.current = Number.POSITIVE_INFINITY;
    setManual(true);
    const tap = ++taps.current;
    // A tap after this one has a turn of its own.
    const over = () => {
      if (mounted.current && tap === taps.current) setManual(false);
    };
    // Without an answer the sync goes on for a minute, and what's wrong is known sooner.
    const enough = setTimeout(over, CONNECTION_MS.trouble);
    // When it fails, this says why at once.
    void app.sync
      .refresh()
      .catch(() => {})
      .then(() => (mounted.current ? refresh() : undefined))
      .finally(() => {
        clearTimeout(enough);
        over();
      });
  };
  return {
    summary,
    syncing,
    syncNow,
    /** Syncing helps once lite is updated, and not before. */
    update: shown?.id === "appold" && !syncing,
    /** Sync stopped, or the server refused something. */
    trouble,
    title,
    titleRef,
  };
}

/** How sync is going in one line, with "Sync now", and the changes the server refused. */
export function SyncSection({
  diag,
  refresh,
  status: { summary, syncing, syncNow, update, title, titleRef },
}: Props & { status: ReturnType<typeof useSyncStatus> }) {
  const styles = useStyles();
  const act = useConnectionAction();
  const refused = diag.totalErrorCount > 0;
  return (
    <View style={styles.section}>
      <Line
        title={syncing ? "Syncing" : title}
        // The old reason may not hold any more, but its room stays.
        detail={summary.detail}
        detailGone={syncing && summary.icon !== null}
        icon={summary.icon && (syncing ? "sync" : summary.icon)}
        live
        titleRef={titleRef}
        wrong={summary.tone === "error" && !syncing}
      >
        {update ? (
          <Button
            label="Get the update"
            kind="plain"
            onPress={() => act("update")}
          />
        ) : (
          <Button
            label="Sync now"
            kind="plain"
            busy={syncing}
            onPress={syncNow}
          />
        )}
      </Line>
      {refused && <SyncErrors diag={diag} refresh={refresh} />}
    </View>
  );
}

/** How many refused changes show before "Show more", so the rest of the page stays in reach. */
const FIRST = 5;

/** The server's message, or its code if the message is blank. */
const reason = (e: SyncErrorItem) => e.message.trim() || e.code;

function SyncErrors({ diag, refresh }: Props) {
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
      app.sync.recount();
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
