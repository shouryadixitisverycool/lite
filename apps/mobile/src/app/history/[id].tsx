import {
  type ExercisePrBests,
  readCustomExercises,
  readPriorExercisePrBests,
  readSelfWorkoutDetail,
  readWorkoutSocial,
  type Sides,
  type SqlDatabase,
  type Uuid,
} from "@lite/core";
import {
  Stack,
  useLocalSearchParams,
  useNavigation,
  useRouter,
} from "expo-router";
import { useHeaderHeight } from "expo-router/react-navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  KeyboardAvoidingView,
  ScrollView,
  type ScrollViewInstance,
  useWindowDimensions,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Moment, ReachedPlates } from "@/achievements/components";
import { useReachedBefore } from "@/achievements/use-achievements";
import { useMoment } from "@/achievements/use-moment";
import { useAppStore } from "@/data/app-store";
import { writeLocal } from "@/data/write";
import {
  CommentBar,
  Comments,
  canComment,
  UnpostedComments,
  useRevealPosted,
} from "@/friends/comments";
import { groupByEmoji, reactedLabel } from "@/friends/logic";
import { countLabel, volumeLabel } from "@/friends/stats";
import { useUnposted } from "@/friends/unposted";
import { liftsOf } from "@/history/finished-lifts";
import { type Finished, LiftPages } from "@/history/lift-pages";
import { vsLastTimeWords } from "@/history/logic";
import { useSaveAsRoutine } from "@/history/save-routine";
import { useSelfRead } from "@/history/use-self-read";
import { useAwaitingSync, useVisibleWorkout } from "@/push/hooks";
import { confirmAction } from "@/settings/confirm";
import { NOTHING_CHANGED, notifyFailure } from "@/settings/failure";
import { Button } from "@/ui/button";
import { Haptic } from "@/ui/haptic";
import { Icon } from "@/ui/icon";
import { IconButton } from "@/ui/icon-button";
import { FailedRead, MessagePage } from "@/ui/message-page";
import { usePopover } from "@/ui/popover";
import { Pressable } from "@/ui/pressable";
import { useReduceMotion } from "@/ui/reduce-motion";
import { useListEnd } from "@/ui/tab-room";
import { Text, themedStyles } from "@/ui/theme";
import { useAndroidBack } from "@/ui/use-android-back";
import { TitleInput, useDrafts } from "@/workout/components";
import { cleanNotes, workoutEdits } from "@/workout/edits";
import { QuietNote } from "@/workout/quiet-note";
import { SidesPill, SidesSheet } from "@/workout/sides";
import { countsSides, exampleSet } from "@/workout/sides-logic";
import { dialCentre, minutesBetween, timeRange } from "@/workout/summary-logic";
import { FinishedMenu } from "@/workout/workout-menu";

const noMenu = () => null;

/**
 * One of your finished workouts: you, the whole workout, then each exercise a
 * swipe away (`LiftPages`). Title and notes edit in place. The menu hides it
 * from friends, saves it as a routine or deletes it. `done=1` is the screen
 * right after Finish, which ends with Done instead of a back arrow and has the
 * menu beside the title. If the workout reached an achievement, the accent
 * moment comes first, once.
 */
export default function SelfWorkoutScreen() {
  const styles = useStyles();
  const end = useListEnd(24);
  const app = useAppStore();
  const router = useRouter();
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  // KeyboardAvoidingView only knows its place under the header, so it would come up short by that much.
  const headerHeight = useHeaderHeight();
  const { id, done } = useLocalSearchParams<{ id: string; done?: string }>();
  const afterFinish = done === "1";
  const read = useCallback(
    async (db: SqlDatabase) => {
      const detail = await readSelfWorkoutDetail(db, {
        ownerId: app.ownerId,
        workoutId: id,
      });
      if (!detail) return null;
      // The old bests for each exercise that set a record, to say what it beat.
      const before: Record<Uuid, ExercisePrBests> = {};
      for (const e of detail.entries) {
        if (!e.sets.some((s) => s.prKinds.length > 0)) continue;
        before[e.id] = await readPriorExercisePrBests(db, {
          ownerId: app.ownerId,
          exerciseId: e.exerciseId,
          beforeStartedAt: detail.workout.startedAt,
          excludeWorkoutId: detail.workout.id,
        });
      }
      const social = await readWorkoutSocial(db, {
        workoutId: id,
        viewerId: app.ownerId,
      });
      // The ones on sets come with the sets.
      const reactions = social?.reactions.filter((r) => r.setId === null) ?? [];
      const clock = await db.get<{ server_clock_offset_ms: number }>(
        "SELECT server_clock_offset_ms FROM sync_meta WHERE id = 1",
      );
      const serverClockOffsetMs = Number(clock?.server_clock_offset_ms ?? 0);
      const custom = await readCustomExercises(db, app.ownerId, {
        includeArchived: true,
      });
      return {
        ...detail,
        before,
        reactions,
        social,
        serverClockOffsetMs,
        custom,
      };
    },
    [app.ownerId, id],
  );
  const { data, failure, nowMs, refresh } = useSelfRead(
    read,
    "Couldn't load workout",
    { failsOnPage: true },
  );
  const moment = useMoment(id, !!data);
  const before = useReachedBefore(id, moment.fresh ? null : data);
  const reached = moment.fresh ? moment.reached : before;
  const { save, saving } = useSaveAsRoutine(id);
  const [deleting, setDeleting] = useState(false);
  const menu = usePopover();
  // The entry whose sides sheet is open.
  const [sidesFor, setSidesFor] = useState<Uuid | null>(null);
  // Set when the delete lands and the screen goes back, so the "gone" card doesn't flash while leaving.
  const left = useRef(false);
  const unposted = useUnposted().filter((c) => c.workoutId === id);
  useVisibleWorkout(id);
  const awaiting = useAwaitingSync(data === null && !left.current, refresh);
  // A reaction to the workout you're doing: it has its own screen.
  const training = data?.workout.finishedAt === null;
  useEffect(() => {
    if (training) router.dismissTo("/workout");
  }, [training, router]);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const drafts = useDrafts();
  const { scroll, onPost, onRow } = useRevealPosted();
  // The title as typed, so "Save as routine" names the routine what the field shows.
  const titleDraft = useRef<string | null>(null);
  const unit = app.weightUnit;
  // The figure is made from these, so they stay the same until the workout changes.
  const lifts = useMemo(() => (data ? liftsOf(data, unit) : []), [data, unit]);
  // The page you're on: the whole workout, then each exercise.
  const [at, setAt] = useState(0);
  const pager = useRef<ScrollViewInstance>(null);
  const { width } = useWindowDimensions();
  const still = useReduceMotion() !== false;
  const turnTo = (i: number) => {
    setAt(i);
    pager.current?.scrollTo({ x: i * width, animated: !still });
  };

  // The summary can sit on any screen the workout was opened from, and ends at home all the same.
  const goHome = () => router.dismissTo("/");
  const inMoment = moment.phase === "moment";
  useAndroidBack(inMoment ? moment.close : afterFinish ? goHome : null);
  const goBack = () =>
    router.canGoBack() ? router.back() : router.replace("/history");
  const openMenu = useRef(() => {});
  openMenu.current = () =>
    afterFinish ? menu.open() : menu.openUnderHeader(headerHeight);
  const busy = deleting || saving;
  // Stable, so the header isn't reset on every render.
  const menuButton = useCallback(
    () => (
      <IconButton
        icon="more_horiz"
        color="text"
        label="Workout options"
        disabled={busy}
        onPress={() => openMenu.current()}
      />
    ),
    [busy],
  );
  // A failed read has no Done button, so it needs the back arrow, also while "Try again" reads.
  const hasFailed = useRef(false);
  if (failure) hasFailed.current = true;
  const header = (
    <Stack.Screen
      options={{
        title: "",
        headerShown: !afterFinish || (data === undefined && hasFailed.current),
        headerRight: data && !afterFinish ? menuButton : noMenu,
      }}
    />
  );
  if (failure)
    return (
      <>
        {header}
        <FailedRead {...failure} />
      </>
    );
  if (data === undefined || left.current || training) return header;
  if (data && moment.phase === "waiting") return header;
  if (data && inMoment)
    return (
      <>
        {header}
        <Moment reached={reached} onClose={moment.close} />
      </>
    );

  if (awaiting)
    return (
      <View style={styles.message}>
        {header}
        <Text role="small">Loading workout…</Text>
      </View>
    );

  if (data === null) {
    return (
      <>
        {header}
        <MessagePage
          title="This workout is gone"
          text="It was deleted, maybe on another device."
          button="Back"
          onPress={goBack}
        >
          <UnpostedComments items={unposted} />
        </MessagePage>
      </>
    );
  }

  const { workout, social } = data;
  const edits = workoutEdits(app);
  // Resolves false if the save failed, so the field goes back to the saved text.
  const write = (fn: Parameters<typeof writeLocal>[1]) =>
    writeLocal(app, fn)
      .then(refresh)
      .then(
        () => true,
        (e: unknown) => {
          notifyFailure("Couldn't save", e, NOTHING_CHANGED);
          return false;
        },
      );
  const setPrivate = (isPrivate: boolean) =>
    void write((tx) => edits.setPrivate(tx, workout.id, isPrivate));
  const setSides = (entryId: Uuid, sides: Sides) =>
    write((tx) => edits.setSides(tx, entryId, sides));
  const sidesEntry = data.entries.find((e) => e.id === sidesFor);
  const title = workout.title.trim() || "Workout";
  const saveAsRoutine = () => {
    // A title typed with the keyboard still up saves first, and names the routine.
    drafts.flush();
    save(titleDraft.current?.trim() || title);
  };

  const deleteNow = () => {
    // Edits to a workout being deleted don't need saving.
    drafts.drop();
    setDeleting(true);
    void writeLocal(app, (tx) => edits.discard(tx, workout.id)).then(
      () => {
        Haptic.confirm();
        // Already left by a back swipe, or another screen is on top: popping now
        // would leave the wrong screen, so coming back shows the "gone" card instead.
        if (!mounted.current || !navigation.isFocused()) return;
        left.current = true;
        goBack();
      },
      (e: unknown) => {
        if (!mounted.current) return;
        // Still here, so later edits save as usual.
        drafts.keep();
        setDeleting(false);
        notifyFailure("Couldn't delete workout", e, NOTHING_CHANGED);
      },
    );
  };
  const remove = () =>
    void confirmAction({
      title: "Delete workout?",
      message: `This deletes its ${countLabel(data.completedSetCount, "set")} for good and updates your PRs.`,
      confirm: "Delete",
      haptic: "none",
      destructive: true,
    }).then((ok) => ok && deleteNow());

  const startMs = Date.parse(workout.startedAt);
  const endMs = startMs + (data.durationMs ?? 0);
  const vs = data.vsLastTime;
  const finished: Finished = {
    data,
    unit,
    startMs,
    time: dialCentre(minutesBetween(startMs, endMs)),
    range: timeRange(startMs, endMs),
    lifts,
    volume: volumeLabel(data.totalVolumeG, unit),
    title: (
      <View ref={menu.row} collapsable={false} style={styles.head}>
        <View style={styles.grow}>
          <TitleInput
            value={workout.title}
            drafts={drafts}
            onDraftChange={(t) => {
              titleDraft.current = t;
            }}
            onCommit={(t) =>
              write((tx) => edits.meta(tx, workout.id, { title: t }))
            }
          />
        </View>
        {afterFinish && (
          <View ref={menu.button} collapsable={false}>
            {menuButton()}
          </View>
        )}
      </View>
    ),
    cheers: data.reactions.length > 0 && (
      <View style={styles.cheers}>
        {groupByEmoji(data.reactions).map((g) => (
          <View
            key={g.emoji}
            style={styles.cheer}
            accessible
            accessibilityLabel={reactedLabel([g])}
          >
            <Text style={styles.emoji}>{g.emoji}</Text>
            <Text style={styles.names}>{g.names.join(", ")}</Text>
          </View>
        ))}
      </View>
    ),
    news: (workout.private || reached.length > 0) && (
      <>
        {workout.private && (
          <View style={styles.private}>
            <Icon name="lock" />
            <View style={styles.grow}>
              <Text style={styles.strong}>Only you can see this</Text>
              <Text role="small">
                It isn't on leaderboards. It still counts in your own stats.
              </Text>
            </View>
            <Button
              label="Share"
              accessibilityLabel="Share with friends"
              onPress={() => setPrivate(false)}
            />
          </View>
        )}
        {reached.length > 0 && (
          <ReachedPlates
            title={moment.fresh ? "Reached today" : "Reached here"}
            reached={reached}
            onOpen={(achievementId) =>
              router.push({
                pathname: "/achievements/[id]",
                params: { id: achievementId },
              })
            }
          />
        )}
      </>
    ),
    lastTime: vs && (
      <LastTime
        {...vsLastTimeWords(vs, unit, nowMs)}
        onOpen={() =>
          router.push({
            pathname: "/history/[id]",
            params: { id: vs.previousWorkoutId },
          })
        }
      />
    ),
    notes: (
      <QuietNote
        addLabel="Add a note"
        value={workout.notes ?? ""}
        placeholder="How did it go?"
        label="Workout notes"
        drafts={drafts}
        onCommit={(text) =>
          write((tx) => edits.meta(tx, workout.id, { notes: cleanNotes(text) }))
        }
      />
    ),
    comments: social && (social.comments.length > 0 || unposted.length > 0) && (
      <View style={styles.pad}>
        <Comments
          social={social}
          nowMs={nowMs + data.serverClockOffsetMs}
          onChanged={refresh}
          onRow={onRow}
        />
      </View>
    ),
    sidesPill: ({ entry, name, item }) =>
      countsSides(item?.kind) && (
        <SidesPill
          name={name}
          sides={entry.effectiveSides}
          onPress={() => setSidesFor(entry.id)}
          onSwitch={() =>
            setSides(entry.id, entry.effectiveSides === 2 ? 1 : 2)
          }
        />
      ),
    openLift: ({ entry }) =>
      router.push({
        pathname: "/exercises/[id]",
        params: { id: entry.exerciseId },
      }),
  };

  return (
    <View
      ref={menu.page}
      style={[styles.screen, afterFinish && { paddingTop: insets.top + 12 }]}
    >
      {header}
      <KeyboardAvoidingView
        style={styles.flex}
        behavior="padding"
        keyboardVerticalOffset={headerHeight}
      >
        <ScrollView
          ref={scroll}
          contentContainerStyle={[
            styles.scroll,
            !canComment(social) && !afterFinish && end,
          ]}
          keyboardShouldPersistTaps="handled"
        >
          <LiftPages
            w={finished}
            at={at}
            setAt={setAt}
            go={turnTo}
            pager={pager}
          />
        </ScrollView>
        {social && !afterFinish && (
          <CommentBar
            social={social}
            onChanged={refresh}
            onPost={(commentId) => {
              // The comments are on the first page.
              turnTo(0);
              onPost(commentId);
            }}
          />
        )}
      </KeyboardAvoidingView>
      {afterFinish && (
        <View style={[styles.footer, { paddingBottom: insets.bottom + 16 }]}>
          <Button haptic="none" label="Done" kind="primary" onPress={goHome} />
        </View>
      )}
      <FinishedMenu
        spot={menu.spot}
        isPrivate={workout.private}
        onPrivate={setPrivate}
        onSave={data.completedSetCount === 0 ? null : saveAsRoutine}
        onDelete={remove}
        onClose={menu.close}
      />
      <SidesSheet
        open={
          sidesEntry
            ? {
                name:
                  lifts.find((l) => l.entry === sidesEntry)?.name ??
                  "Unknown exercise",
                sides: sidesEntry.effectiveSides,
                example: exampleSet(
                  sidesEntry.sets.filter((s) => s.completedAt !== null),
                ),
              }
            : null
        }
        unit={unit}
        onChange={(sides) => {
          if (sidesFor) void setSides(sidesFor, sides);
        }}
        onClose={() => setSidesFor(null)}
      />
    </View>
  );
}

/** One sentence on how it compares, which opens the other workout. */
function LastTime({
  title,
  details,
  onOpen,
}: {
  title: string;
  details: string;
  onOpen: () => void;
}) {
  const styles = useStyles();
  return (
    <Pressable
      feedback="dim"
      style={styles.lastTime}
      onPress={onOpen}
      accessibilityRole="button"
      accessibilityLabel={`${title}. ${details}`}
      accessibilityHint="Opens that workout"
    >
      <View style={styles.grow}>
        <Text role="heading">{title}</Text>
        <Text role="small">{details}</Text>
      </View>
      <Icon name="chevron_right" color="muted" />
    </Pressable>
  );
}

const useStyles = themedStyles((c) => ({
  screen: { flex: 1, backgroundColor: c.background },
  flex: { flex: 1 },
  scroll: { paddingBottom: 24 },
  grow: { flex: 1, minWidth: 0 },
  strong: { fontWeight: "600" },
  pad: { paddingHorizontal: 16 },
  message: { padding: 16, gap: 6 },
  // The menu button's own margin makes up the rest of the padding.
  head: { flexDirection: "row", alignItems: "flex-start", marginRight: -12 },
  private: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingHorizontal: 16,
  },
  cheers: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
    paddingHorizontal: 16,
  },
  cheer: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    minHeight: 40,
    maxWidth: "100%",
    paddingHorizontal: 12,
    borderRadius: 8,
    backgroundColor: c.secondary,
  },
  emoji: { fontSize: 18, lineHeight: 24 },
  names: { flexShrink: 1, fontSize: 14, fontWeight: "600" },
  lastTime: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    minHeight: 48,
    paddingHorizontal: 16,
  },
  footer: {
    paddingHorizontal: 16,
    paddingTop: 12,
    backgroundColor: c.background,
  },
}));
