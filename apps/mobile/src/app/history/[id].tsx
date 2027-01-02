import {
  type ExercisePrBests,
  gramsToUnit,
  isAnySideLogged,
  isSplit,
  readCustomExercises,
  readPriorExercisePrBests,
  readSelfWorkoutDetail,
  readWorkoutSocial,
  resolveExercise,
  type SelfWorkoutDetailEntry,
  type Sides,
  type SqlDatabase,
  type Uuid,
  type WeightUnit,
} from "@lite/core";
import {
  Stack,
  useLocalSearchParams,
  useNavigation,
  useRouter,
} from "expo-router";
import { useHeaderHeight } from "expo-router/react-navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { KeyboardAvoidingView, ScrollView, View } from "react-native";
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
import { durationLabel, groupByEmoji, reactedLabel } from "@/friends/logic";
import {
  countLabel,
  groupDigits,
  groupSupersets,
  muscleTags,
  noteText,
  rpeLabel,
} from "@/friends/stats";
import { useUnposted } from "@/friends/unposted";
import { DeltaStrip } from "@/history/components";
import {
  longDateLabel,
  shortDateLabel,
  vsLastTimeItems,
} from "@/history/logic";
import { useSaveAsRoutine } from "@/history/save-routine";
import { useSelfRead } from "@/history/use-self-read";
import { useAwaitingSync, useVisibleWorkout } from "@/push/hooks";
import { confirmAction } from "@/settings/confirm";
import { NOTHING_CHANGED, notifyFailure } from "@/settings/failure";
import { useGlWorks } from "@/stage/gl-support";
import { heatForExercise } from "@/stage/heat";
import { me } from "@/stage/people";
import { standing } from "@/stage/person-figure";
import { PersonPanel } from "@/stage/person-panel";
import { NotHereYet } from "@/sync/not-here-yet";
import { Button } from "@/ui/button";
import { Haptic } from "@/ui/haptic";
import { Icon } from "@/ui/icon";
import { IconButton } from "@/ui/icon-button";
import { useLargeText, useTextScale } from "@/ui/large-text";
import { FailedRead, MessagePage } from "@/ui/message-page";
import { usePopover } from "@/ui/popover";
import { Pressable } from "@/ui/pressable";
import { useListEnd } from "@/ui/tab-room";
import { Text, themedStyles } from "@/ui/theme";
import { useAndroidBack } from "@/ui/use-android-back";
import { TitleInput, useDrafts } from "@/workout/components";
import { cleanNotes, workoutEdits } from "@/workout/edits";
import { setLabels } from "@/workout/logic";
import { QuietNote } from "@/workout/quiet-note";
import { SetValue } from "@/workout/set-value";
import { SidesPill, SidesSheet } from "@/workout/sides";
import { countsSides, exampleSet } from "@/workout/sides-logic";
import {
  bestsOf,
  dialCentre,
  dialLaps,
  earnedReps,
  minutesBetween,
  recordRows,
  timeRange,
} from "@/workout/summary-logic";
import { FinishedMenu } from "@/workout/workout-menu";

const noMenu = () => null;

/**
 * One of your finished workouts (UI v1 spec, "Finish"): the hour dial, sets
 * and volume, new bests against the old ones, "vs last time", and every set
 * with its records and who reacted. Title and notes edit in place. The menu
 * hides it from friends, saves it as a routine or deletes it. `done=1` is the
 * screen right after Finish, which ends with Done instead of a back arrow and
 * has the menu beside the title. If the workout reached an achievement, the
 * accent moment comes first, once.
 */
export default function SelfWorkoutScreen() {
  const styles = useStyles();
  const end = useListEnd(24);
  const large = useLargeText();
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
      // The old bests for each exercise that set a record, for "New bests".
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
      const countsSidesIds = new Set(
        detail.entries.flatMap((e) =>
          countsSides(resolveExercise(e.exerciseId, custom)?.kind)
            ? [e.id]
            : [],
        ),
      );
      return {
        ...detail,
        before,
        reactions,
        social,
        serverClockOffsetMs,
        countsSidesIds,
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
  const works = useGlWorks();
  const { scroll, onPost, onRow } = useRevealPosted();
  // The title as typed, so "Save as routine" names the routine what the field shows.
  const titleDraft = useRef<string | null>(null);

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

  if (awaiting && awaiting !== "loading")
    return (
      <>
        {header}
        <NotHereYet
          what="workout"
          trouble={awaiting}
          back={{ label: "Back", onPress: goBack }}
        />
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
  const unit = app.weightUnit;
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
  const minutes = minutesBetween(startMs, endMs);
  const vs = data.vsLastTime;
  const muscles = muscleTags(data.primaryMuscles, 4).join(", ");
  const nameOf = (entry: SelfWorkoutDetailEntry) =>
    entry.exerciseName ??
    data.customExerciseNames[entry.exerciseId] ??
    "Unknown exercise";
  // As on home, an exercise with nothing logged stays out, unless its note has something to say.
  const shown = data.entries.filter(
    (e) => e.sets.some(isAnySideLogged) || noteText(e.notes),
  );
  const records = data.entries.flatMap((e) => {
    const before = data.before[e.id];
    if (!before) return [];
    // Core leaves warm-ups out of records.
    const countedOf = (entry: SelfWorkoutDetailEntry) =>
      entry.sets.filter((s) => isAnySideLogged(s) && s.type !== "warmup");
    const counted = countedOf(e);
    const same = data.entries.filter((o) => o.exerciseId === e.exerciseId);
    const kinds = [...new Set(e.sets.flatMap((s) => s.prKinds))];
    // One split set, a warm-up too, makes core compare volume on both sides.
    const hasSplitSet = same.some((o) => o.sets.some(isSplit));
    const rows = recordRows(
      kinds,
      before,
      { ...bestsOf(counted, e.effectiveSides, e.assisted), hasSplitSet },
      unit,
      e.assisted ? earnedReps(same.flatMap(countedOf), before, counted) : null,
    );
    return rows.length > 0 ? [{ entry: e, rows }] : [];
  });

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
          <View
            ref={menu.row}
            collapsable={false}
            style={[styles.pad, styles.head]}
          >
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
              <Text role="small">{longDateLabel(startMs)}</Text>
            </View>
            {afterFinish && (
              <View ref={menu.button} collapsable={false}>
                {menuButton()}
              </View>
            )}
          </View>

          <View style={[styles.hero, large && styles.heroLarge]}>
            <View
              style={styles.dialColumn}
              accessible
              accessibilityLabel={`${durationLabel(endMs - startMs) ?? ""}, ${timeRange(startMs, endMs)}`}
            >
              <Dial
                startMinute={new Date(startMs).getMinutes()}
                minutes={minutes}
              />
              <Text role="minimum" style={styles.range}>
                {timeRange(startMs, endMs)}
              </Text>
            </View>
            <View style={styles.stats}>
              <Stat
                value={groupDigits(data.completedSetCount)}
                label={data.completedSetCount === 1 ? "set" : "sets"}
              />
              <Stat
                value={groupDigits(gramsToUnit(data.totalVolumeG, unit))}
                label={`${unit} lifted`}
              />
            </View>
          </View>
          {muscles.length > 0 &&
            (works ? (
              <Worked muscles={data.primaryMuscles} />
            ) : (
              <Text role="small" style={styles.pad}>
                {muscles}
              </Text>
            ))}
          {data.reactions.length > 0 && (
            <View style={[styles.pad, styles.reactions]}>
              {groupByEmoji(data.reactions).map((g) => (
                <View
                  key={g.emoji}
                  style={styles.reaction}
                  accessible
                  accessibilityLabel={reactedLabel([g])}
                >
                  <Text style={styles.reactionEmoji}>{g.emoji}</Text>
                  <Text style={styles.reactionNames}>{g.names.join(", ")}</Text>
                </View>
              ))}
            </View>
          )}

          {workout.private && (
            <View style={[styles.block, styles.private]}>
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

          {records.length > 0 && (
            <View style={styles.block}>
              <Text role="heading" accessibilityRole="header">
                New bests
              </Text>
              {records.map(({ entry, rows }) => (
                <View key={entry.id} style={styles.recordGroup}>
                  <Text style={styles.strong}>{nameOf(entry)}</Text>
                  {rows.map((r) => (
                    <View
                      key={r.kind}
                      style={styles.record}
                      accessible
                      accessibilityLabel={`${r.label}, ${r.before === null ? "" : `${r.before} to `}${r.after} ${r.unit}`.trim()}
                    >
                      <Text role="small" style={styles.recordLabel}>
                        {r.label}
                      </Text>
                      <View
                        style={[
                          styles.recordNumbers,
                          large && styles.recordNumbersLarge,
                        ]}
                      >
                        {r.before !== null && (
                          <View style={styles.recordValue}>
                            <Text role="date" style={styles.was}>
                              {r.before}
                            </Text>
                            <Icon
                              name="arrow_forward"
                              size="small"
                              color="muted"
                            />
                          </View>
                        )}
                        <View style={styles.recordValue}>
                          <Text role="date">{r.after}</Text>
                          {r.unit !== "" && <Text role="small">{r.unit}</Text>}
                        </View>
                      </View>
                    </View>
                  ))}
                </View>
              ))}
            </View>
          )}

          {vs && (
            <View style={styles.block}>
              <Text role="heading" accessibilityRole="header">
                vs last time
              </Text>
              <Text role="small">
                {[
                  vs.matchedBy === "routine" ? "Same routine" : "Same title",
                  vs.previousTitle.trim() || "Workout",
                  shortDateLabel(Date.parse(vs.previousStartedAt), nowMs),
                ]
                  .filter(Boolean)
                  .join(", ")}
              </Text>
              <DeltaStrip items={vsLastTimeItems(vs, unit)} />
            </View>
          )}

          <View style={styles.block}>
            <QuietNote
              addLabel="Add a note"
              addStyle={styles.addNote}
              value={workout.notes ?? ""}
              placeholder="How did it go?"
              label="Workout notes"
              drafts={drafts}
              onCommit={(text) =>
                write((tx) =>
                  edits.meta(tx, workout.id, { notes: cleanNotes(text) }),
                )
              }
            />
          </View>

          {groupSupersets(shown, (e) => e.supersetGroup).map((group) => {
            const blocks = group.items.map((entry) => (
              <ExerciseBlock
                key={entry.id}
                entry={entry}
                name={nameOf(entry)}
                unit={unit}
                grouped={group.supersetGroup !== null}
                sides={
                  data.countsSidesIds.has(entry.id)
                    ? entry.effectiveSides
                    : null
                }
                onSides={() => setSidesFor(entry.id)}
                onSwitchSides={() =>
                  setSides(entry.id, entry.effectiveSides === 2 ? 1 : 2)
                }
                onOpen={() =>
                  router.push({
                    pathname: "/exercises/[id]",
                    params: { id: entry.exerciseId },
                  })
                }
              />
            ));
            if (group.supersetGroup === null) return blocks;
            return (
              <View
                key={`superset-${group.items[0]?.id}`}
                style={styles.superset}
              >
                <Text role="small" style={styles.supersetLabel}>
                  Superset, {countLabel(group.items.length, "exercise")}
                </Text>
                {blocks}
              </View>
            );
          })}
          {social && (social.comments.length > 0 || unposted.length > 0) && (
            <View style={styles.block}>
              <Comments
                social={social}
                nowMs={nowMs + data.serverClockOffsetMs}
                onChanged={refresh}
                onRow={onRow}
              />
            </View>
          )}
        </ScrollView>
        {social && !afterFinish && (
          <CommentBar social={social} onChanged={refresh} onPost={onPost} />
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
                name: nameOf(sidesEntry),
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

/** The hour dial: one tick per minute, lit clockwise from the start minute; a second lap lights the inner ring (spec call 17). */
function Dial(props: { startMinute: number; minutes: number }) {
  const styles = useStyles();
  // The words inside grow with the text, and the ring with them.
  const size = DIAL * Math.min(useTextScale(), BIGGEST);
  const box = { width: size, height: size };
  const laps = dialLaps(props.minutes);
  const centre = dialCentre(props.minutes);
  return (
    <View style={[styles.dial, box]}>
      {[0, 1].flatMap((ring) =>
        ring === 1 && props.minutes <= 60
          ? []
          : Array.from({ length: 60 }, (_, i) => (
              // A full-size layer turned about the dial's centre, with the tick at its top.
              <View
                // biome-ignore lint/suspicious/noArrayIndexKey: a tick is its position on the dial
                key={`${ring}-${i}`}
                style={[
                  styles.tickLayer,
                  box,
                  {
                    transform: [
                      { rotate: `${(props.startMinute + i) * 6}deg` },
                    ],
                  },
                ]}
              >
                <View
                  style={[
                    styles.tick,
                    ring === 1 && styles.innerTick,
                    i < (laps[ring] ?? 0) && styles.tickLit,
                  ]}
                />
              </View>
            )),
      )}
      <Text
        role="date"
        style={styles.dialValue}
        maxFontSizeMultiplier={BIGGEST}
      >
        {centre.value}
      </Text>
      <Text role="minimum">{centre.unit}</Text>
    </View>
  );
}

/** You, with the muscles you trained lit up and their names beside you. */
function Worked({ muscles }: { muscles: readonly string[] }) {
  // The list is new after every read of the workout, but says the same.
  const key = muscles.join();
  const figure = useMemo(
    () =>
      standing(
        heatForExercise({
          primaryMuscles: key.split(","),
          secondaryMuscles: [],
        }),
      ),
    [key],
  );
  return (
    <PersonPanel
      testID="worked-figure"
      person={me()}
      figure={figure}
      label="Your figure"
    >
      <Text role="small">Worked</Text>
      <Text role="heading" maxFontSizeMultiplier={1.4}>
        {muscleTags(muscles, 6).join(", ")}
      </Text>
    </PersonPanel>
  );
}

function Stat(props: { value: string; label: string }) {
  const styles = useStyles();
  return (
    <View>
      <Text role="date" style={styles.stat} maxFontSizeMultiplier={BIGGEST}>
        {props.value}
      </Text>
      <Text role="small">{props.label}</Text>
    </View>
  );
}

/** One exercise: its name, its note, then one row per logged set with an accent cell, the value, RPE and reactions. */
function ExerciseBlock({
  entry,
  name,
  unit,
  grouped,
  sides,
  onSides,
  onSwitchSides,
  onOpen,
}: {
  entry: SelfWorkoutDetailEntry;
  name: string;
  unit: WeightUnit;
  /** In a superset, which draws the lines above and below all its exercises. */
  grouped: boolean;
  /** How many times its sets count toward volume. Null for an exercise without volume. */
  sides: Sides | null;
  onSides: () => void;
  onSwitchSides: () => Promise<boolean>;
  onOpen: () => void;
}) {
  const styles = useStyles();
  // As wide as two digits need, which grow with the text.
  const size = CELL - CELL_TEXT + CELL_TEXT * useTextScale();
  const box = { width: size, height: size };
  const labels = setLabels(entry.sets.map((s) => s.type));
  const notes = noteText(entry.notes);
  return (
    <View style={[styles.block, grouped && styles.grouped]}>
      <View style={styles.blockHead}>
        <Pressable
          feedback="dim"
          onPress={onOpen}
          accessibilityRole="button"
          accessibilityLabel={name}
          accessibilityHint="Shows this exercise's progress"
          style={styles.grow}
        >
          <Text style={styles.strong}>{name}</Text>
        </Pressable>
        {sides !== null && (
          <SidesPill
            name={name}
            sides={sides}
            onPress={onSides}
            onSwitch={onSwitchSides}
          />
        )}
      </View>
      {notes && <Text role="small">{notes}</Text>}
      {entry.sets.map((set, i) => {
        const rpe = rpeLabel(set.rpe);
        const reactions = groupByEmoji(set.reactions);
        const pr = set.prKinds.length > 0;
        const label = labels[i] ?? "Set";
        return (
          <View key={set.id} style={styles.setBlock}>
            <View style={styles.setRow}>
              <View
                style={[styles.cell, box]}
                accessible
                accessibilityLabel={`Set ${label}${pr ? ", new best" : ""}`}
              >
                {pr && (
                  <View style={styles.cellArrow}>
                    <Icon name="arrow_upward" size="tiny" color="onAccent" />
                  </View>
                )}
                <Text style={styles.cellText}>{label}</Text>
              </View>
              <View style={styles.setBody}>
                <SetValue set={set} unit={unit} />
                {rpe && <Text role="small">{rpe}</Text>}
                {reactions.length > 0 && (
                  <Text
                    role="small"
                    style={styles.setReactions}
                    accessibilityLabel={reactedLabel(reactions)}
                  >
                    {reactions
                      .map((g) => `${g.emoji} ${g.names.join(", ")}`)
                      .join("   ")}
                  </Text>
                )}
              </View>
            </View>
          </View>
        );
      })}
    </View>
  );
}

const DIAL = 120;
/** The numbers here are already very large, so they stop growing at this. */
const BIGGEST = 1.5;

const CELL = 36;
/** How much of that is the number. */
const CELL_TEXT = 24;

const useStyles = themedStyles((c) => ({
  screen: { flex: 1, backgroundColor: c.background },
  flex: { flex: 1 },
  scroll: { paddingBottom: 24 },
  pad: { paddingHorizontal: 16, paddingBottom: 12 },
  grow: { flex: 1, minWidth: 0 },
  // The menu button's own margin makes up the rest of the padding.
  head: { flexDirection: "row", alignItems: "flex-start", paddingRight: 4 },
  private: { flexDirection: "row", alignItems: "center", gap: 12 },
  strong: { fontWeight: "600" },
  message: { padding: 16, gap: 6 },
  hero: {
    flexDirection: "row",
    alignItems: "center",
    gap: 24,
    paddingHorizontal: 16,
    paddingBottom: 12,
  },
  heroLarge: { flexWrap: "wrap", rowGap: 12 },
  dialColumn: { alignItems: "center" },
  range: { marginTop: 4 },
  dial: {
    alignItems: "center",
    justifyContent: "center",
  },
  tickLayer: {
    position: "absolute",
    top: 0,
    left: 0,
    alignItems: "center",
  },
  tick: {
    width: 2.5,
    height: 9,
    marginTop: 4,
    borderRadius: 1,
    backgroundColor: c.line,
  },
  innerTick: { marginTop: 16 },
  tickLit: { backgroundColor: c.accent },
  dialValue: { fontSize: 36, lineHeight: 36 },
  stats: { gap: 12 },
  stat: { fontSize: 44, lineHeight: 44 },
  block: {
    paddingHorizontal: 16,
    paddingVertical: 12,
    gap: 6,
    borderTopWidth: 1,
    borderColor: c.line,
  },
  blockHead: { flexDirection: "row", alignItems: "center", gap: 12 },
  // The space inside its block is enough.
  addNote: { marginVertical: -12 },
  recordGroup: { marginTop: 6 },
  // The numbers go under the label when large text leaves no room for both.
  record: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "baseline",
    columnGap: 8,
    paddingVertical: 2,
  },
  recordLabel: { flexGrow: 1, flexShrink: 1 },
  // No wrap here: a row only as wide as what's in it can round to a hair less, and its last part drops a line.
  recordNumbers: { flexDirection: "row", alignItems: "baseline", columnGap: 8 },
  // A whole line, where the new number can go under the old one.
  recordNumbersLarge: { width: "100%", flexWrap: "wrap" },
  // The unit stays with its number.
  recordValue: { flexDirection: "row", alignItems: "baseline", columnGap: 8 },
  was: { color: c.muted },
  // A line above and below, none between its exercises. The margin puts the next block's top line over the lower one.
  superset: {
    borderTopWidth: 1,
    borderBottomWidth: 1,
    marginBottom: -1,
    borderColor: c.line,
  },
  supersetLabel: { paddingHorizontal: 16, paddingTop: 12 },
  grouped: { borderTopWidth: 0 },
  setBlock: { gap: 2 },
  setRow: { flexDirection: "row", alignItems: "center", gap: 12 },
  cell: {
    borderRadius: 8,
    alignItems: "center",
    justifyContent: "center",
    // Every set on a finished workout is logged, so every cell is accent.
    backgroundColor: c.accent,
  },
  cellArrow: { position: "absolute", top: 1, right: 0 },
  cellText: { fontSize: 16, fontWeight: "600", color: c.onAccent },
  setBody: {
    flex: 1,
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    columnGap: 12,
  },
  setReactions: { flexGrow: 1, flexShrink: 1, textAlign: "right" },
  reactions: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  reaction: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    minHeight: 40,
    maxWidth: "100%",
    paddingHorizontal: 12,
    borderRadius: 8,
    backgroundColor: c.secondary,
  },
  reactionEmoji: { fontSize: 18, lineHeight: 24 },
  reactionNames: { flexShrink: 1, fontSize: 14, fontWeight: "600" },
  footer: {
    paddingHorizontal: 16,
    paddingTop: 12,
    backgroundColor: c.background,
  },
}));
