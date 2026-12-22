import {
  readSelfWorkouts,
  type SelfWorkoutCursor,
  type SelfWorkoutSummary,
} from "@lite/core";
import { Stack, useFocusEffect, useRouter } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { ActivityIndicator, FlatList, View } from "react-native";
import { useAppStore } from "@/data/app-store";
import { countLabel } from "@/friends/stats";
import { WorkoutSummaryRow } from "@/history/components";
import { groupByMonth } from "@/history/logic";
import { notify } from "@/settings/confirm";
import { cycleChangedRows } from "@/sync/sync-loop";
import { Button } from "@/ui/button";
import { Text, themedStyles, useColors } from "@/ui/theme";

const PAGE_SIZE = 20;

interface Loaded {
  workouts: SelfWorkoutSummary[];
  nextCursor: SelfWorkoutCursor | null;
  nowMs: number;
}

type Row =
  | { kind: "month"; key: string; title: string }
  | { kind: "workout"; key: string; workout: SelfWorkoutSummary };

/** Every finished workout, newest first, a page at a time. */
export default function HistoryScreen() {
  const styles = useStyles();
  const c = useColors();
  const app = useAppStore();
  const router = useRouter();
  const [data, setData] = useState<Loaded | undefined>(undefined);
  const [loadingMore, setLoadingMore] = useState(false);
  const loadingMoreRef = useRef(false);
  // The latest cursor, for a load-more retried outside a render.
  const cursorRef = useRef<SelfWorkoutCursor | null>(null);
  // A load-more that a refresh skipped or dropped. FlatList won't fire
  // onEndReached again for the same content, so the refresh runs it after.
  const wantMore = useRef(false);
  const loadMoreRef = useRef<() => void>(() => {});
  // The `moreTicket` of the page being read, to tell a stale one from a live one.
  const inFlight = useRef(0);
  // A refresh replaces the list, so it drops any load-more still in flight. A
  // load-more never drops a refresh: it waits for it, so a pulled deletion
  // can't be papered over by a page appended to the old list.
  const refreshTicket = useRef(0);
  const moreTicket = useRef(0);
  const refreshing = useRef<Promise<unknown> | null>(null);
  const loadedCount = useRef(0);
  const mounted = useRef(true);
  const failing = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const fail = useCallback((e: unknown) => {
    if (!mounted.current || failing.current) return;
    failing.current = true;
    notify("Couldn't load history", String(e));
  }, []);

  // Re-reads from the top, keeping as many rows as are already loaded.
  const refresh = useCallback(() => {
    const mine = ++refreshTicket.current;
    moreTicket.current++;
    const nowMs = Date.now();
    const limit = Math.max(PAGE_SIZE, loadedCount.current);
    const run = app.store
      .read((db) => readSelfWorkouts(db, { ownerId: app.ownerId, limit }))
      .then((page) => {
        if (!mounted.current || mine !== refreshTicket.current) return;
        failing.current = false;
        loadedCount.current = page.workouts.length;
        cursorRef.current = page.nextCursor;
        setData({
          workouts: page.workouts,
          nextCursor: page.nextCursor,
          nowMs,
        });
      }, fail);
    refreshing.current = run;
    return run.finally(() => {
      if (refreshing.current !== run) return;
      refreshing.current = null;
      if (wantMore.current && mounted.current) {
        wantMore.current = false;
        loadMoreRef.current();
      }
    });
  }, [app, fail]);

  useFocusEffect(
    useCallback(() => {
      void refresh();
      return app.sync.engine.subscribe((e) => {
        if (cycleChangedRows(e)) void refresh();
      });
    }, [app, refresh]),
  );

  const loadMore = () => {
    const cursor = cursorRef.current;
    if (!cursor) return;
    // A ref, because onEndReached can fire twice before loadingMore re-renders.
    if (loadingMoreRef.current) {
      // The page in flight is already stale (a refresh replaced the list), so
      // ask again when it settles; otherwise this is just a duplicate fire.
      if (inFlight.current !== moreTicket.current) wantMore.current = true;
      return;
    }
    // While a refresh is reading, its result decides what the next page is.
    if (refreshing.current) {
      wantMore.current = true;
      return;
    }
    loadingMoreRef.current = true;
    const mine = ++moreTicket.current;
    inFlight.current = mine;
    const base = refreshTicket.current;
    setLoadingMore(true);
    void app.store
      .read((db) =>
        readSelfWorkouts(db, {
          ownerId: app.ownerId,
          limit: PAGE_SIZE,
          cursor,
        }),
      )
      .then((page) => {
        if (!mounted.current) return;
        if (mine !== moreTicket.current || base !== refreshTicket.current) {
          // A refresh replaced the list meanwhile; ask again once it lands.
          wantMore.current = true;
          return;
        }
        cursorRef.current = page.nextCursor;
        setData((prev) => {
          if (!prev) return prev;
          const seen = new Set(prev.workouts.map((w) => w.id));
          const workouts = [
            ...prev.workouts,
            ...page.workouts.filter((w) => !seen.has(w.id)),
          ];
          loadedCount.current = workouts.length;
          return { ...prev, workouts, nextCursor: page.nextCursor };
        });
      }, fail)
      .finally(() => {
        loadingMoreRef.current = false;
        if (mounted.current) setLoadingMore(false);
        // The refresh that dropped this page may have finished first.
        if (wantMore.current && !refreshing.current && mounted.current) {
          wantMore.current = false;
          loadMoreRef.current();
        }
      });
  };
  loadMoreRef.current = loadMore;

  const header = <Stack.Screen options={{ title: "History" }} />;
  if (!data) return header;

  const rows: Row[] = groupByMonth(data.workouts, (w) =>
    Date.parse(w.startedAt),
  ).flatMap((section) => [
    {
      kind: "month" as const,
      key: `month-${section.title}`,
      title: section.title,
    },
    ...section.items.map((w) => ({
      kind: "workout" as const,
      key: w.id,
      workout: w,
    })),
  ]);

  return (
    <>
      {header}
      <FlatList
        data={rows}
        keyExtractor={(r) => r.key}
        contentContainerStyle={styles.screen}
        onEndReached={loadMore}
        onEndReachedThreshold={0.5}
        ListEmptyComponent={
          <View style={styles.empty}>
            <Text style={styles.emptyTitle}>No workouts yet</Text>
            <Text style={styles.muted}>
              Finished workouts land here, newest first, with their PRs and your
              friends' reactions.
            </Text>
            <View style={styles.emptyAction}>
              <Button
                label="Back to home"
                kind="primary"
                onPress={() => router.dismissTo("/")}
              />
            </View>
          </View>
        }
        ListFooterComponent={
          data.workouts.length === 0 ? undefined : data.nextCursor ? (
            <View style={styles.footer}>
              {loadingMore ? (
                <ActivityIndicator color={c.primary} />
              ) : (
                <Button label="Load more" kind="plain" onPress={loadMore} />
              )}
            </View>
          ) : (
            <Text style={styles.end}>
              {countLabel(data.workouts.length, "workout")}. That's all of them.
            </Text>
          )
        }
        renderItem={({ item }) =>
          item.kind === "month" ? (
            <Text style={styles.month} accessibilityRole="header">
              {item.title}
            </Text>
          ) : (
            <WorkoutSummaryRow
              workout={item.workout}
              unit={app.weightUnit}
              nowMs={data.nowMs}
              onPress={() =>
                router.push({
                  pathname: "/history/[id]",
                  params: { id: item.workout.id },
                })
              }
            />
          )
        }
      />
    </>
  );
}

const useStyles = themedStyles((c) => ({
  screen: { padding: 16, gap: 10, paddingBottom: 40 },
  muted: { fontSize: 14, color: c.muted, textAlign: "center" },
  month: {
    fontSize: 13,
    fontWeight: "700",
    letterSpacing: 0.6,
    textTransform: "uppercase",
    color: c.muted,
    marginTop: 10,
    marginHorizontal: 4,
  },
  empty: { alignItems: "center", gap: 8, paddingVertical: 48 },
  emptyTitle: { fontSize: 20, fontWeight: "700" },
  emptyAction: { marginTop: 8 },
  footer: { paddingVertical: 12, alignItems: "center" },
  end: {
    fontSize: 13,
    color: c.muted,
    textAlign: "center",
    paddingVertical: 16,
  },
}));
