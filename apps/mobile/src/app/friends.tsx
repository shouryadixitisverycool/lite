import {
  type FriendOverview,
  type RecentFriendActivityItem,
  readFriendBodies,
  readFriendsOverview,
  readRecentFriendActivity,
  resolveExerciseName,
  type SqlDatabase,
} from "@lite/core";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  FlatList,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  RefreshControl,
  useWindowDimensions,
  View,
} from "react-native";
import { useAppStore } from "@/data/app-store";
import {
  beginFriendsRead,
  useHiddenFriends,
  useToggleReaction,
} from "@/friends/actions";
import { UnpostedComments } from "@/friends/comments";
import { SectionTitle } from "@/friends/components";
import { seedFakeFriends } from "@/friends/dev-seed";
import { type LiveFriend, LiveStage } from "@/friends/live-stage";
import { reactionSummary } from "@/friends/logic";
import { PairStage } from "@/friends/pair-stage";
import { Places } from "@/friends/places";
import { Poster } from "@/friends/poster";
import { useUnposted } from "@/friends/unposted";
import { useFocusedRead } from "@/friends/use-focused-read";
import { useIsLive } from "@/friends/use-is-live";
import { notifyFailure } from "@/settings/failure";
import { castCrew } from "@/stage/people";
import { holdStills } from "@/stage/stills";
import { useFriendsSafe } from "@/sync/connection-sheet";
import { ConnectionTitle } from "@/sync/connection-title";
import { Button } from "@/ui/button";
import { IconButton } from "@/ui/icon-button";
import { FailedRead } from "@/ui/message-page";
import { Pressable } from "@/ui/pressable";
import { useTabRoom } from "@/ui/tab-room";
import { Text, themedStyles, useColors } from "@/ui/theme";
import { roles } from "@/ui/type";

// "Training now" ends 3 hours after a friend's last activity, elapsed time
// counts minutes, and day labels change at midnight, so the screen re-reads
// this often while it's visible.
const CLOCK_REFRESH_MS = 30_000;
// The posters go back this far and stop at this many, so the page ends.
const ACTIVITY_DAYS = 14;
const ACTIVITY_LIMIT = 20;
/** Posters that are there from the start. */
const FIRST = 2;
/** What comes in above leaves what you're looking at where it is, unless you're at the top. */
const STAY = { minIndexForVisible: 0, autoscrollToTopThreshold: 8 };

type Item =
  { key: "quiet" } | { key: string; workout: RecentFriendActivityItem };

const training = (f: FriendOverview): f is LiveFriend =>
  f.activity.kind === "training_now" && !f.activity.workout.private;

/** Friends (docs/UI.md, "Friends screen"). Reads only the local database, which pull fills. */
export default function FriendsScreen() {
  const styles = useStyles();
  const c = useColors();
  const room = useTabRoom();
  const app = useAppStore();
  const router = useRouter();
  // Set by the invite screen after accepting, so the confirmation shows here.
  const { added, addedName } = useLocalSearchParams<{
    added?: string;
    addedName?: string;
  }>();

  const read = useCallback(
    async (db: SqlDatabase, nowMs: number) => {
      const landed = beginFriendsRead(app.sync);
      return {
        // Each read adds the stored server clock offset for its time windows.
        overview: await readFriendsOverview(db, { nowMs }),
        bodies: await readFriendBodies(db, { nowMs }),
        activity: await readRecentFriendActivity(db, {
          nowMs,
          days: ACTIVITY_DAYS,
          limit: ACTIVITY_LIMIT,
        }),
        landed,
      };
    },
    [app],
  );
  const { data, failure, nowMs, era, refresh, refreshing, onRefresh } =
    useFocusedRead(read, {
      errorTitle: "Couldn't load friends",
      clockMs: CLOCK_REFRESH_MS,
      failsOnPage: true,
    });
  // Once the new data shows, so a caught-up friend never shows from the read before.
  useEffect(() => data?.landed(), [data]);

  const react = useToggleReaction(refresh);
  const removedIds = useHiddenFriends();
  const unposted = useUnposted();
  const isLive = useIsLive(era);
  // The same one each time, so a poster draws again only when something on it changed.
  const openWorkout = useCallback(
    (id: string) =>
      router.push({ pathname: "/friend-workout/[id]", params: { id } }),
    [router],
  );
  const safe = useFriendsSafe();
  const [choosing, setChoosing] = useState<string | null>(null);
  const [liveShown, setLiveShown] = useState(true);
  // Not from onViewableItemsChanged, which can wait for a scroll that a short page never has.
  const view = useRef({ top: 0, liveEnd: Number.POSITIVE_INFINITY }).current;
  const look = () => setLiveShown(view.top < view.liveEnd);
  const scrolled = (e: NativeSyntheticEvent<NativeScrollEvent>) => {
    holdStills();
    view.top = e.nativeEvent.contentOffset.y;
    look();
  };

  const shown = useMemo(() => {
    if (!data) return null;
    // Hide friends removed here whose drop hasn't reached the local owners list.
    const friends = data.overview.friends.filter(
      (f) => !removedIds.has(f.owner.userId),
    );
    const live = friends.filter(training);
    const workouts = data.activity.items.filter(
      (i) => !removedIds.has(i.owner.userId),
    );
    const items: Item[] = [
      ...workouts.map((workout) => ({
        key: workout.summary.workout.id,
        workout,
      })),
      ...(workouts.length === 0 && live.length === 0
        ? [{ key: "quiet" as const }]
        : []),
    ];
    return { friends, live, items };
  }, [data, removedIds]);

  const header = (
    <ConnectionTitle
      title="Friends"
      beside={48}
      headerRight={renderAddFriend}
      safe={safe}
    />
  );
  if (!data || !shown)
    return (
      <>
        <View style={styles.top}>{header}</View>
        {failure && <FailedRead {...failure} />}
      </>
    );
  const { overview, activity } = data;
  const { friends, live, items } = shown;
  // The seeded library first, then the custom exercises the pull brought.
  const nameOf = (id: string) =>
    resolveExerciseName(id, overview.customExerciseNames) ??
    resolveExerciseName(id, activity.customExerciseNames) ??
    undefined;
  // Friends' timestamps come from server time, so "Today" and elapsed time
  // compare against server time too.
  const serverNowMs = nowMs + overview.serverClockOffsetMs;
  // The pulled name, once it arrives, is newer than the one the accept returned.
  const addedFriendName =
    overview.friends.find((f) => f.owner.userId === added)?.owner.displayName ??
    addedName;
  const openProfile = (userId: string) =>
    router.push({ pathname: "/friend/[userId]", params: { userId } });
  const cast = castCrew(app.ownerId, data.bodies.friendIds);

  const renderItem = ({ item }: { item: Item }) => {
    if ("workout" in item) {
      const { workout: w } = item;
      const { bestSet } = w.summary;
      return (
        <Poster
          item={w}
          person={cast.get(w.owner.userId)}
          exercise={
            bestSet && (nameOf(bestSet.exerciseId) ?? "Unknown exercise")
          }
          unit={app.weightUnit}
          nowMs={serverNowMs}
          selfId={app.ownerId}
          ownerNames={activity.ownerNames}
          choosing={choosing === item.key}
          onChoose={setChoosing}
          onOpen={openWorkout}
          onReact={react}
        />
      );
    }
    return (
      <View style={styles.padded}>
        <BigText text="Quiet two weeks" />
      </View>
    );
  };

  return (
    <FlatList
      testID="friends"
      data={friends.length > 0 ? items : []}
      renderItem={renderItem}
      keyExtractor={(i) => i.key}
      initialNumToRender={FIRST}
      windowSize={5}
      maintainVisibleContentPosition={STAY}
      onScroll={scrolled}
      scrollEventThrottle={100}
      onScrollEndDrag={scrolled}
      onMomentumScrollEnd={scrolled}
      onScrollBeginDrag={() => setChoosing(null)}
      contentContainerStyle={[
        styles.screen,
        room > 0 && { paddingBottom: room + 24 },
      ]}
      refreshControl={
        <RefreshControl
          refreshing={refreshing}
          onRefresh={onRefresh}
          tintColor={c.primary}
          colors={[c.primary]}
        />
      }
      ListHeaderComponent={
        <View style={styles.top}>
          {header}
          {added ? (
            <Pressable
              haptic="tap"
              feedback="dim"
              style={styles.banner}
              accessibilityRole="button"
              accessibilityHint="Dismisses this message"
              onPress={() =>
                router.setParams({ added: undefined, addedName: undefined })
              }
            >
              <Text style={styles.bannerText}>
                You and {addedFriendName} are now friends
              </Text>
            </Pressable>
          ) : null}
          {unposted.length > 0 && (
            <View style={styles.padded}>
              <SectionTitle title="Not posted" />
              <Text role="small">
                These didn't get there. The workout went private, was deleted,
                or you're no longer friends.
              </Text>
              <UnpostedComments items={unposted} />
            </View>
          )}
          {friends.length > 0 ? (
            <Places
              friends={friends}
              dayBoundariesMs={overview.dayBoundariesMs}
              nowMs={serverNowMs}
              onProfile={openProfile}
            />
          ) : (
            <NoFriends onAdd={() => router.push("/add-friend")} />
          )}
          {live.length > 0 && (
            // Up here it never unmounts, so it keeps whoever you went to.
            <View
              testID="live"
              onLayout={({ nativeEvent: { layout } }) => {
                view.liveEnd = layout.y + layout.height;
                look();
              }}
            >
              <LiveStage
                friends={live}
                bodies={data.bodies}
                selfId={app.ownerId}
                unit={app.weightUnit}
                isLive={isLive}
                onScreen={liveShown}
                nowMs={serverNowMs}
                nameOf={nameOf}
                reactions={(list) =>
                  reactionSummary(list, app.ownerId, overview.ownerNames)
                }
                onWorkout={openWorkout}
                onReact={react}
              />
            </View>
          )}
        </View>
      }
      ListFooterComponent={
        __DEV__ ? (
          <Button
            label="Seed fake friends (dev)"
            kind="plain"
            onPress={() =>
              void app.store
                .transaction((tx) =>
                  seedFakeFriends(tx, app.ownerId, Date.now()),
                )
                .then(refresh, (e: unknown) =>
                  notifyFailure("Couldn't seed", e),
                )
            }
          />
        ) : undefined
      }
    />
  );
}

/**
 * React Navigation calls `headerRight` as a plain function, not as a
 * component, so the button's hooks must run inside its own element (see
 * renderFriendsLink in index.tsx).
 */
const renderAddFriend = () => <AddFriendButton />;

function AddFriendButton() {
  const router = useRouter();
  return (
    <IconButton
      icon="add"
      color="text"
      haptic="none"
      label="Add friend"
      onPress={() => router.push("/add-friend")}
    />
  );
}

function NoFriends({ onAdd }: { onAdd: () => void }) {
  const styles = useStyles();
  return (
    <View style={[styles.padded, styles.empty]}>
      <PairStage them={null} height={300} scrolls />
      <BigText text="Train with a friend" header />
      <Button label="Add friend" kind="primary" onPress={onAdd} />
    </View>
  );
}

/** Scales itself, because Android stops capped letters but lets their line grow on. */
function BigText({ text, header }: { text: string; header?: boolean }) {
  const fontSize =
    roles.timer.fontSize * Math.min(1.2, useWindowDimensions().fontScale);
  return (
    <Text
      role="timer"
      allowFontScaling={false}
      accessibilityRole={header ? "header" : undefined}
      style={{ fontSize, lineHeight: fontSize * 1.1 }}
    >
      {text}
    </Text>
  );
}

const useStyles = themedStyles((c) => ({
  screen: { gap: 12, paddingBottom: 32 },
  top: { gap: 12, paddingTop: 4 },
  padded: { paddingHorizontal: 16 },
  banner: {
    marginHorizontal: 16,
    borderRadius: 8,
    paddingHorizontal: 16,
    paddingVertical: 12,
    backgroundColor: c.surface,
  },
  bannerText: { fontWeight: "600" },
  empty: { gap: 16 },
}));
