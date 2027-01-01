import {
  clearInboxItem,
  type InboxItem,
  markInboxSeen,
  readInbox,
  type SqlDatabase,
} from "@lite/core";
import { useFocusEffect } from "expo-router";
import {
  type RefObject,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { AccessibilityInfo, AppState, SectionList, View } from "react-native";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useAppStore } from "@/data/app-store";
import { useHiddenFriends } from "@/friends/actions";
import { useSelfRead } from "@/history/use-self-read";
import { InboxRow } from "@/inbox/inbox-row";
import { KindsButton } from "@/inbox/kinds-sheet";
import { useLeftOut } from "@/inbox/listed";
import { withoutPeople } from "@/inbox/logic";
import { useListInFront } from "@/push/hooks";
import { serverNow } from "@/recap/logic";
import { notifyFailure } from "@/settings/failure";
import { Button } from "@/ui/button";
import { FailedRead } from "@/ui/message-page";
import { ScreenTitle } from "@/ui/screen-title";
import { Text, themedStyles } from "@/ui/theme";

/** React Navigation calls this as a plain function, so the button is a component of its own. */
const headerRight = () => <KindsButton />;

/**
 * What happened since you last looked (docs/UI.md, "Notifications"). Seeing the
 * list marks it read on all your phones, and what was new stays under "New"
 * until you leave.
 */
export default function NotificationsScreen() {
  const styles = useStyles();
  const app = useAppStore();
  const { ownerId, weightUnit } = app;
  const read = useCallback(
    async (db: SqlDatabase, nowMs: number) => ({
      inbox: await readInbox(db, { ownerId, nowMs }),
      serverNowMs: await serverNow(db, nowMs),
    }),
    [ownerId],
  );
  const { data, failure, refresh } = useSelfRead(
    read,
    "Couldn't load notifications",
    {
      failsOnPage: true,
    },
  );

  const inFront = useListInFront();
  // "5 min" moves on while you look.
  useFocusEffect(
    useCallback(() => {
      const timer = setInterval(() => {
        if (AppState.currentState === "active") void refresh();
      }, 60_000);
      return () => clearInterval(timer);
    }, [refresh]),
  );

  const [seen, setSeen] = useState<ReadonlySet<string>>(new Set());
  useEffect(() => {
    // A sync in the background can bring something nobody has looked at yet.
    // So can a read that ends just after you opened a row.
    if (!data || !inFront.current || AppState.currentState !== "active") return;
    const { items, unreadCount, newestMs } = data.inbox;
    if (unreadCount === 0 || newestMs === null) return;
    setSeen(
      (s) =>
        new Set([...s, ...items.filter((i) => i.unread).map((i) => i.key)]),
    );
    void app.store
      .transaction((tx) => markInboxSeen(tx, app.writer, newestMs))
      .then(() => app.sync.trigger("local_write"))
      .catch(() => {}); // they stay new, and the next visit tries again
  }, [data, app, inFront]);

  const { gone, undoable, clear, undo } = useClearing(
    data?.inbox.items,
    refresh,
    inFront,
  );
  const leftOut = useLeftOut();
  const removed = useHiddenFriends();
  const sections = useMemo(() => {
    const items = withoutPeople(data?.inbox.items ?? [], removed).filter(
      (i) => !leftOut.has(i.kind) && i.atMs > (gone.get(i.key) ?? -Infinity),
    );
    const isNew = (i: InboxItem) => i.unread || seen.has(i.key);
    return [
      { title: "New", data: items.filter(isNew) },
      { title: "Earlier", data: items.filter((i) => !isNew(i)) },
    ].filter((s) => s.data.length > 0);
  }, [data, removed, leftOut, gone, seen]);

  // The phone's own bar, or the floating workout card.
  const { bottom } = useSafeAreaInsets();
  return (
    <GestureHandlerRootView style={styles.screen}>
      <ScreenTitle
        title="Notifications"
        beside={48}
        headerRight={headerRight}
      />
      {!data && failure && <FailedRead {...failure} />}
      {data && (
        <SectionList
          sections={sections}
          keyExtractor={(i) => i.key}
          stickySectionHeadersEnabled={false}
          contentContainerStyle={{ paddingBottom: bottom + 96 }}
          renderSectionHeader={({ section }) => (
            <Text
              role="heading"
              style={styles.title}
              accessibilityRole="header"
            >
              {section.title}
            </Text>
          )}
          renderItem={({ item, section }) => (
            <InboxRow
              // Something newer on a row you're swiping starts over in its place.
              key={item.atMs}
              item={item}
              isNew={section.title === "New"}
              unit={weightUnit}
              nowMs={data.serverNowMs}
              onClear={clear}
            />
          )}
          ListEmptyComponent={Empty}
        />
      )}
      {undoable && (
        <View style={[styles.undo, { bottom: bottom + 16 }]}>
          <Text style={styles.undoText}>Cleared</Text>
          <Button kind="plain" compact label="Undo" onPress={undo} />
        </View>
      )}
    </GestureHandlerRootView>
  );
}

/**
 * Clearing can't be taken back once it's saved (`clearInboxItem`). So the last
 * one waits until you clear another, leave the page or leave the app.
 */
function useClearing(
  items: readonly InboxItem[] | undefined,
  refresh: () => Promise<void>,
  inFront: RefObject<boolean>,
) {
  // Not `app`, which is a new object when a sync changes your weight unit.
  const { store, writer, sync } = useAppStore();
  /** How far each one is cleared. Something newer under the same key shows again. */
  const [gone, setGone] = useState<ReadonlyMap<string, number>>(new Map());
  const [undoable, setUndoable] = useState(false);
  const waiting = useRef<InboxItem | null>(null);

  const putBack = useCallback(
    (item: InboxItem) =>
      setGone((g) => new Map([...g].filter(([key]) => key !== item.key))),
    [],
  );
  const save = useCallback(() => {
    const item = waiting.current;
    waiting.current = null;
    setUndoable(false);
    if (!item) return;
    return store
      .transaction((tx) => clearInboxItem(tx, writer, item))
      .then(
        () => sync.trigger("local_write"),
        (e: unknown) => {
          putBack(item);
          notifyFailure("Couldn't clear it", e);
        },
      );
  }, [store, writer, sync, putBack]);

  useFocusEffect(
    useCallback(() => {
      const sub = AppState.addEventListener("change", (s) => {
        if (s === "background") save();
      });
      return () => {
        sub.remove();
        save();
      };
    }, [save]),
  );
  // Something new happened on the workout you just cleared. Its row is back, and
  // once the clear is saved it has only what's new.
  // biome-ignore lint/correctness/useExhaustiveDependencies: a clear (`gone`) can land after the newer thing did
  useEffect(() => {
    const item = waiting.current;
    if (item && items?.some((i) => i.key === item.key && i.atMs > item.atMs))
      void save()?.then(refresh);
  }, [items, gone, save, refresh]);

  const clear = useCallback(
    (item: InboxItem) => {
      save();
      waiting.current = item;
      setGone((g) => new Map(g).set(item.key, item.atMs));
      setUndoable(true);
      // A swipe can end just after you left, when nothing else would save it.
      if (!inFront.current || AppState.currentState === "background") save();
      else
        AccessibilityInfo.announceForAccessibility(
          "Cleared. Undo is at the bottom.",
        );
    },
    [save, inFront],
  );
  const undo = useCallback(() => {
    if (waiting.current) putBack(waiting.current);
    waiting.current = null;
    setUndoable(false);
  }, [putBack]);
  return { gone, undoable, clear, undo };
}

function Empty() {
  const styles = useStyles();
  return (
    <View style={styles.empty}>
      <Text style={styles.wave}>👋</Text>
      <Text role="heading">Quiet so far</Text>
      <Text role="small" style={styles.center}>
        Reactions, comments and PRs land here.
      </Text>
    </View>
  );
}

const useStyles = themedStyles((c) => ({
  screen: { flex: 1, backgroundColor: c.background },
  title: { paddingHorizontal: 16, paddingTop: 16 },
  undo: {
    position: "absolute",
    left: 16,
    right: 16,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingLeft: 16,
    borderRadius: 8,
    backgroundColor: c.secondary,
  },
  undoText: { flexShrink: 1 },
  empty: {
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 32,
    paddingTop: 72,
  },
  // look-ok text-size: an emoji as the picture
  wave: { fontSize: 56 },
  center: { textAlign: "center" },
}));
