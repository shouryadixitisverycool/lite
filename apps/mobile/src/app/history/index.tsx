import {
  readSelfWorkouts,
  type SelfWorkoutCursor,
  type SelfWorkoutSummary,
} from "@lite/core";
import { useFocusEffect, useRouter } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { ActivityIndicator, FlatList, View } from "react-native";
import { useAppStore } from "@/data/app-store";
import { countLabel } from "@/friends/stats";
import { WorkoutSummaryRow } from "@/history/components";
import { groupByMonth } from "@/history/logic";
import { COME_BACK, notifyFailure } from "@/settings/failure";
import { cycleChangedRows } from "@/sync/sync-loop";
import { Button } from "@/ui/button";
import { ScreenTitle } from "@/ui/screen-title";
import { useListEnd } from "@/ui/tab-room";
import { Text, themedStyles, useColors } from "@/ui/theme";

const PAGE_SIZE = 20;

interface Loaded {
  workouts: SelfWorkoutSummary[];
  nextCursor: SelfWorkoutCursor | null;
}

type Row =
  | { kind: "month"; key: string; title: string }
  | {
      kind: "workout";
      key: string;
      workout: SelfWorkoutSummary;
      first: boolean;
    };

/** Every finished workout with a logged set, newest first, a page at a time. */
export default function HistoryScreen() {
  const styles = useStyles();
  const end = useListEnd(40);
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

  const fail = useCallback((e: unknown, message?: string) => {
    if (!mounted.current || failing.current) return;
    failing.current = true;
    notifyFailure("Couldn't load history", e, message);
  }, []);

  // Re-reads from the top, keeping as many rows as are already loaded.
  const refresh = useCallback(() => {
    const mine = ++refreshTicket.current;
    moreTicket.current++;
    const limit = Math.max(PAGE_SIZE, loadedCount.current);
    const run = app.store
      .read((db) => readSelfWorkouts(db, { ownerId: app.ownerId, limit }))
      .then(
        (page) => {
          if (!mounted.current || mine !== refreshTicket.current) return;
          failing.current = false;
          loadedCount.current = page.workouts.length;
          cursorRef.current = page.nextCursor;
          setData({
            workouts: page.workouts,
            nextCursor: page.nextCursor,
          });
        },
        (e: unknown) => fail(e, COME_BACK),
      );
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
      .then(
        (page) => {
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
        },
        // Coming back re-reads only the rows already loaded, so don't suggest it.
        (e: unknown) => fail(e),
      )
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

  const header = <ScreenTitle title="Workouts" />;
  if (!data) return header;

  // A workout finished with nothing logged says nothing here, as on home's Recent.
  const shown = data.workouts.filter((w) => w.totalSets > 0);
  const rows: Row[] = groupByMonth(shown, (w) =>
    Date.parse(w.startedAt),
  ).flatMap((section) => [
    {
      kind: "month" as const,
      key: `month-${section.title}`,
      title: section.title,
    },
    ...section.items.map((w, i) => ({
      kind: "workout" as const,
      key: w.id,
      workout: w,
      first: i === 0,
    })),
  ]);

  return (
    <>
      {header}
      <FlatList
        data={rows}
        keyExtractor={(r) => r.key}
        contentContainerStyle={[styles.screen, end]}
        onEndReached={loadMore}
        onEndReachedThreshold={0.5}
        ListEmptyComponent={
          <View style={styles.empty}>
            <Text role="small">No workouts yet</Text>
            <View style={styles.emptyAction}>
              <Button
                haptic="none"
                label="Back to home"
                kind="primary"
                onPress={() => router.dismissTo("/")}
              />
            </View>
          </View>
        }
        ListFooterComponent={
          shown.length === 0 &&
          !data.nextCursor ? undefined : data.nextCursor ? (
            <View style={styles.footer}>
              {loadingMore ? (
                <ActivityIndicator color={c.primary} />
              ) : (
                <Button label="Load more" kind="plain" onPress={loadMore} />
              )}
            </View>
          ) : (
            <Text role="small" style={styles.end}>
              {countLabel(shown.length, "workout")}
            </Text>
          )
        }
        renderItem={({ item }) =>
          item.kind === "month" ? (
            <Text
              role="heading"
              style={styles.month}
              accessibilityRole="header"
            >
              {item.title}
            </Text>
          ) : (
            <WorkoutSummaryRow
              workout={item.workout}
              unit={app.weightUnit}
              divider={!item.first}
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

const useStyles = themedStyles(() => ({
  screen: { paddingHorizontal: 16 },
  month: { marginTop: 20, marginBottom: 2 },
  empty: { alignItems: "flex-start", gap: 16, paddingVertical: 24 },
  emptyAction: { alignSelf: "stretch" },
  footer: { paddingVertical: 12, alignItems: "center" },
  end: { textAlign: "center", paddingVertical: 16 },
}));
