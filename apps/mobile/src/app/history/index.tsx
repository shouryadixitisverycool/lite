import {
  readSelfWorkouts,
  type SelfWorkoutCursor,
  type SelfWorkoutSummary,
} from "@lite/core";
import { useFocusEffect, useRouter } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { ActivityIndicator, FlatList } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useAppStore } from "@/data/app-store";
import { whenLabel } from "@/friends/logic";
import { countLabel } from "@/friends/stats";
import { compactVolume, groupByMonth, shortDateLabel } from "@/history/logic";
import { Pad, Screen } from "@/iron/kit";
import { Missing, Reading } from "@/iron/missing";
import { WorkoutRow } from "@/iron/parts";
import type { PegSet } from "@/iron/pegs";
import { readPegs } from "@/iron/read-pegs";
import { useStage } from "@/iron/use-stage";
import { notify } from "@/settings/confirm";
import { cycleChangedRows } from "@/sync/sync-loop";
import { Text, themedStyles, useColors } from "@/ui/theme";

const PAGE_SIZE = 20;

interface Loaded {
  workouts: SelfWorkoutSummary[];
  pegs: Record<string, PegSet[][]>;
  nextCursor: SelfWorkoutCursor | null;
  nowMs: number;
}

type Row =
  | { kind: "month"; key: string; title: string }
  | { kind: "workout"; key: string; workout: SelfWorkoutSummary };

/** Every finished workout, newest first, a page at a time. */
export default function HistoryScreen() {
  const styles = useStyles();
  const { bottom } = useSafeAreaInsets();
  useStage();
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
  const loaded = useRef(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const fail = useCallback((e: unknown) => {
    if (!mounted.current || failing.current) return;
    failing.current = true;
    setError(String(e));
    if (loaded.current) notify("Couldn't load history", String(e));
  }, []);

  // Re-reads from the top, keeping as many rows as are already loaded.
  const refresh = useCallback(() => {
    const mine = ++refreshTicket.current;
    moreTicket.current++;
    const nowMs = Date.now();
    const limit = Math.max(PAGE_SIZE, loadedCount.current);
    const run = app.store
      .read(async (db) => {
        const page = await readSelfWorkouts(db, {
          ownerId: app.ownerId,
          limit,
        });
        return {
          ...page,
          pegs: await readPegs(
            db,
            page.workouts.map((w) => w.id),
          ),
        };
      })
      .then((page) => {
        if (!mounted.current || mine !== refreshTicket.current) return;
        failing.current = false;
        loaded.current = true;
        setError(null);
        loadedCount.current = page.workouts.length;
        cursorRef.current = page.nextCursor;
        setData({
          workouts: page.workouts,
          pegs: page.pegs,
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
      .read(async (db) => {
        const page = await readSelfWorkouts(db, {
          ownerId: app.ownerId,
          limit: PAGE_SIZE,
          cursor,
        });
        return {
          ...page,
          pegs: await readPegs(
            db,
            page.workouts.map((w) => w.id),
          ),
        };
      })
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
          return {
            ...prev,
            workouts,
            pegs: { ...prev.pegs, ...page.pegs },
            nextCursor: page.nextCursor,
          };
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

  if (!data)
    return (
      <Screen title="History" onBack="auto">
        <Reading what="history" error={error} onRetry={() => void refresh()} />
      </Screen>
    );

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
    <Screen title="History" onBack="auto">
      <FlatList
        data={rows}
        keyExtractor={(r) => r.key}
        showsVerticalScrollIndicator={false}
        contentContainerStyle={[
          styles.list,
          { paddingBottom: 32 + bottom },
          rows.length === 0 && styles.grow,
        ]}
        onEndReached={loadMore}
        onEndReachedThreshold={0.5}
        ListEmptyComponent={
          <Missing
            bare="pegs"
            title="No workouts yet"
            action="Lift"
            onAction={() => router.dismissTo("/")}
          />
        }
        ListFooterComponent={
          data.nextCursor ? (
            loadingMore ? (
              <ActivityIndicator color={c.text} style={styles.foot} />
            ) : (
              <Pad
                glyph="down"
                accessibilityLabel="Load more"
                onPress={loadMore}
              />
            )
          ) : undefined
        }
        renderItem={({ item }) => {
          if (item.kind === "month")
            return (
              <Text style={styles.month} accessibilityRole="header">
                {item.title}
              </Text>
            );
          const w = item.workout;
          const ms = Date.parse(w.startedAt);
          const title = w.title.trim() || "Workout";
          const volume = compactVolume(w.totalVolumeG, app.weightUnit);
          const when = shortDateLabel(ms, data.nowMs);
          return (
            <WorkoutRow
              pegs={data.pegs[w.id] ?? []}
              title={title}
              when={when}
              value={w.totalVolumeG > 0 ? volume : null}
              prCount={w.prCount}
              bells={w.reactionCount}
              unit={app.weightUnit}
              accessibilityLabel={[
                title,
                whenLabel(ms, data.nowMs),
                countLabel(w.totalSets, "set"),
                w.totalVolumeG > 0 ? volume : null,
                w.prCount > 0 ? countLabel(w.prCount, "PR") : null,
                w.reactionCount > 0
                  ? countLabel(w.reactionCount, "bell")
                  : null,
                w.syncError ? "not synced" : null,
              ]
                .filter(Boolean)
                .join(", ")}
              onPress={() =>
                router.push({ pathname: "/history/[id]", params: { id: w.id } })
              }
            />
          );
        }}
      />
    </Screen>
  );
}

const useStyles = themedStyles(() => ({
  list: { paddingHorizontal: 20, gap: 6 },
  grow: { flexGrow: 1 },
  month: { fontSize: 28, fontWeight: "800", marginTop: 18 },
  foot: { paddingVertical: 16 },
}));
