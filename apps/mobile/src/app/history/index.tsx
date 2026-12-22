import {
  readSelfWorkouts,
  type SelfWorkoutCursor,
  type SelfWorkoutSummary,
  type SqlDatabase,
} from "@lite/core";
import { useFocusEffect, useRouter } from "expo-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { FlatList, StyleSheet, View } from "react-native";
import { useCrew } from "@/crew/crew-store";
import { heatOf, readMuscles } from "@/crew/heat";
import { lineUp } from "@/crew/history-line";
import { Past } from "@/crew/person-page";
import { Place } from "@/crew/place";
import { useAppStore } from "@/data/app-store";
import { countLabel } from "@/friends/stats";
import { useFocusedRead } from "@/friends/use-focused-read";
import { groupByMonth } from "@/history/logic";
import { notify } from "@/settings/confirm";
import type { CameraSpec, FigureSpec } from "@/stage/engine";
import { BodyTouch } from "@/stage/stage";
import { cycleChangedRows } from "@/sync/sync-loop";
import { Haptic } from "@/ui/haptic";
import { Key, T, useRoom } from "@/ui/kit";

const PAGE_SIZE = 20;
const CAMERA: CameraSpec = {
  at: [0, 0.72, -1],
  height: 3.5,
  width: 2.5,
  pitch: 0.3,
};

interface Loaded {
  workouts: SelfWorkoutSummary[];
  nextCursor: SelfWorkoutCursor | null;
  nowMs: number;
}

/** Every workout you've done, as the body it left you with. The newest stand in line on top. */
export default function HistoryScreen() {
  const { me } = useCrew();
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

  const ids = (data?.workouts ?? [])
    .flatMap((w) => w.exercisesPreview.map((e) => e.exerciseId))
    .join();
  const read = useCallback(
    (db: SqlDatabase) => readMuscles(db, ids === "" ? [] : ids.split(",")),
    [ids],
  );
  const { data: muscles } = useFocusedRead(read, {
    errorTitle: "Couldn't load history",
  });
  const figures = useMemo<FigureSpec[]>(
    () =>
      // Nothing yet is an outline waiting to be filled in, like an empty spot in the crew.
      data?.workouts.length === 0
        ? [{ id: "past:none", person: me, at: [0, 0], ghost: true }]
        : lineUp(
            me,
            (data?.workouts ?? []).slice(0, 5).map((w) => ({
              id: w.id,
              heat: heatOf(
                w.exercisesPreview.map((e) => ({
                  ...(muscles?.get(e.exerciseId) ?? {
                    primary: [],
                    secondary: [],
                  }),
                  sets: e.completedSetCount * 1.6,
                })),
              ),
            })),
          ),
    [data, me, muscles],
  );
  if (!data) return null;
  const months = groupByMonth(data.workouts, (w) => Date.parse(w.startedAt));
  const open = (id: string) =>
    router.push({ pathname: "/history/[id]", params: { id } });
  return (
    <Place
      person={me}
      figures={figures}
      camera={CAMERA}
      open={0.4}
      list={(opening, bottom, onScroll) => (
        <FlatList
          onScroll={onScroll}
          scrollEventThrottle={16}
          data={months}
          keyExtractor={(m) => m.title}
          showsVerticalScrollIndicator={false}
          onEndReached={loadMore}
          onEndReachedThreshold={0.5}
          initialNumToRender={3}
          contentContainerStyle={styles.grow}
          ListFooterComponentStyle={styles.grow}
          ListHeaderComponent={
            <View>
              {opening}
              <View style={styles.touch}>
                <BodyTouch
                  id={null}
                  style={styles.fill}
                  label={
                    data.workouts.length > 0
                      ? "Your last workouts, newest in front"
                      : "An empty outline. Your workouts will stand here"
                  }
                  onPerson={(id) => {
                    if (id === "past:none") return;
                    Haptic.arrive();
                    open(id.replace("past:", ""));
                  }}
                />
              </View>
            </View>
          }
          ListEmptyComponent={
            <Month>
              <T as="title">No workouts yet</T>
            </Month>
          }
          ListFooterComponent={
            <Month last>
              <View style={[styles.end, { paddingBottom: bottom }]}>
                {data.nextCursor ? (
                  <Key
                    icon="down"
                    label="Older workouts"
                    busy={loadingMore}
                    onPress={loadMore}
                  />
                ) : data.workouts.length > 0 ? (
                  <T as="small" tone="soft">
                    {countLabel(data.workouts.length, "workout")}
                  </T>
                ) : null}
              </View>
            </Month>
          }
          renderItem={({ item }) => (
            <Month>
              <T as="title" accessibilityRole="header">
                {item.title}
              </T>
              <Past
                person={me}
                nowMs={data.nowMs}
                onOpen={open}
                info={(id) =>
                  muscles?.get(id) ?? { primary: [], secondary: [] }
                }
                workouts={item.items.map((w) => ({
                  id: w.id,
                  title: w.title,
                  startedAt: w.startedAt,
                  records: w.prCount,
                  work: w.exercisesPreview.map((e) => ({
                    exerciseId: e.exerciseId,
                    sets: e.completedSetCount,
                  })),
                }))}
              />
            </Month>
          )}
        />
      )}
    />
  );
}

function Month({
  children,
  last = false,
}: {
  children: React.ReactNode;
  /** Carries the floor on to the bottom of the screen. */
  last?: boolean;
}) {
  const room = useRoom();
  return (
    <View
      style={[
        styles.month,
        last && styles.grow,
        { backgroundColor: room.floor },
      ]}
    >
      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  touch: { position: "absolute", top: 0, left: 0, right: 0, bottom: 0 },
  grow: { flexGrow: 1 },
  month: { paddingHorizontal: 18, paddingTop: 16 },
  end: { alignItems: "center", minHeight: 400 },
});
