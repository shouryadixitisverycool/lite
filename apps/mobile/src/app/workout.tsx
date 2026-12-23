import {
  gramsToUnit,
  type PrKind,
  platesPerSide,
  resolveExercise,
  restSecondsAfter,
  type SyncStoreTx,
  stepSizes,
  type Uuid,
  unitToGrams,
} from "@lite/core";
import { type Href, useNavigation, useRouter } from "expo-router";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  PanResponder,
  ScrollView,
  type ScrollViewInstance,
  StyleSheet,
  useWindowDimensions,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import Svg, { Circle } from "react-native-svg";
import { useCrew } from "@/crew/crew-store";
import { Floor } from "@/crew/floor";
import { heatForExercise, muscleIndex } from "@/crew/heat";
import { MiniBody } from "@/crew/mini";
import { rest, useRest } from "@/crew/rest";
import { sent, useWorkout } from "@/crew/workout-store";
import { useAppStore } from "@/data/app-store";
import { useExerciseCatalog } from "@/exercises/use-exercise-catalog";
import { setValueLabel } from "@/friends/logic";
import { countLabel, volumeLabel } from "@/friends/stats";
import {
  type KnownSetType,
  moveEntry,
  prBannerTitle,
  REST_OPTIONS,
  restLabel,
  SET_TYPE_LABELS,
  SET_TYPES,
} from "@/history/logic";
import { setFields } from "@/routines/logic";
import { confirmAction, notify } from "@/settings/confirm";
import type { Scene } from "@/stage/engine";
import { moveFor, moveOf } from "@/stage/moves";
import { HEAT, useRoomColors } from "@/stage/people";
import { BodyTouch, stage, useScene } from "@/stage/stage";
import { Haptic } from "@/ui/haptic";
import { Icon } from "@/ui/icon";
import {
  Act,
  Bar,
  InRoom,
  Key,
  Press,
  Sheet,
  T,
  Token,
  useRoom,
} from "@/ui/kit";
import { stepHaptic } from "@/ui/stepper-logic";
import {
  NoteField,
  TitleField,
  useDrafts,
  WorkoutClock,
} from "@/workout/components";
import { Dial } from "@/workout/dial";
import { cleanNotes, workoutEdits } from "@/workout/edits";
import { progress, setLabels, suggestionFor } from "@/workout/logic";
import type { EntryView, SetRow, WorkoutView } from "@/workout/read-workout";
import { WorkoutFinishedError } from "@/workout/set-actions";

const MAX_GRAMS = 1_000_000;
const RECORD_MS = 5000;
/** Ink on a solid HEAT plate, the same in both themes. */
const ON_HEAT = "#2B0B00";
/** As long as the rep a logged set plays, less the settling. */
const REP_MS = 1450;

export default function WorkoutRoute() {
  const { view } = useWorkout();
  const router = useRouter();
  const navigation = useNavigation();
  const leaving = useRef(false);
  useEffect(() => {
    // Opened from a link or the rest notification: leaving must not bounce back.
    sent.toWorkout = true;
  }, []);
  useEffect(() => {
    // Finished or discarded somewhere else while this was open.
    if (view === null && !leaving.current && navigation.isFocused())
      router.dismissTo("/");
  }, [view, navigation, router]);
  if (!view) return null;
  // Keyed, so a workout swapped in by sync gets fresh fields.
  return <Training key={view.id} view={view} leaving={leaving} />;
}

type Menu = { kind: "lift" } | { kind: "set"; setId: Uuid } | null;

/**
 * Training. Your body does the lift, the dials say what's on the bar, and one
 * press logs it. Drag your body to turn it; the row of bodies on top is the
 * whole session.
 */
function Training({
  view,
  leaving,
}: {
  view: WorkoutView;
  leaving: React.RefObject<boolean>;
}) {
  const app = useAppStore();
  const router = useRouter();
  const navigation = useNavigation();
  const crew = useCrew();
  const catalog = useExerciseCatalog();
  const { refresh } = useWorkout();
  const { me } = crew;
  const { height } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const room = useRoomColors(me);
  const resting = useRest();
  const drafts = useDrafts();
  const edits = workoutEdits(app);
  const p = progress(view.entries);

  const [entryId, setEntryId] = useState<Uuid | null>(null);
  const [setId, setSetId] = useState<Uuid | null>(null);
  const [menu, setMenu] = useState<Menu>(null);
  const [logging, setLogging] = useState<Uuid | null>(null);
  /** Goes up each time a dial should ask for its number. */
  const [ask, setAsk] = useState({ weight: 0, reps: 0 });
  /** Numbers on their way to the phone's storage, which the screen hasn't read back yet. */
  const saving = useRef(new Set<string>());
  /** The lift whose last rep is still moving. The view stays on it till then. */
  const [rep, setRep] = useState<ReturnType<typeof moveFor> | null>(null);
  const [record, setRecord] = useState<{
    title: string;
    value: string;
    n: number;
  } | null>(null);

  const next = view.entries.find((e) =>
    e.sets.some((s) => s.id === p.currentSetId),
  );
  const entry =
    view.entries.find((e) => e.id === entryId) ??
    next ??
    view.entries.at(-1) ??
    null;
  const exercise = entry
    ? resolveExercise(entry.exerciseId, catalog.customById)
    : null;
  const picked = entry?.sets.find((s) => s.id === setId) ?? null;
  const current =
    picked ??
    entry?.sets.find((s) => s.completedAt === null && s.id !== logging) ??
    entry?.sets.at(-1) ??
    null;
  const name = exercise?.name ?? "Unknown exercise";

  // A lift added from the picker is the one you want to do.
  const count = useRef(view.entries.length);
  useEffect(() => {
    if (view.entries.length > count.current) {
      setEntryId(view.entries.at(-1)?.id ?? null);
      setSetId(null);
    }
    count.current = view.entries.length;
  }, [view.entries]);
  useEffect(() => {
    if (!record) return;
    const t = setTimeout(() => setRecord(null), RECORD_MS);
    return () => clearTimeout(t);
  }, [record]);

  useEffect(() => {
    if (rep === null) return;
    const t = setTimeout(() => setRep(null), REP_MS);
    return () => clearTimeout(t);
  }, [rep]);

  const write = (
    fn: (tx: SyncStoreTx) => Promise<unknown>,
    /** Runs once it's on the phone, before the screen re-reads. */
    saved?: () => void,
  ): Promise<boolean> =>
    app.store
      .transaction(fn)
      .then(() => {
        saved?.();
        app.sync.trigger("local_write");
      })
      .then(refresh)
      .then(
        () => true,
        (e: unknown) => {
          // A tap queued behind Finish. The finish already re-read everything.
          if (!(e instanceof WorkoutFinishedError))
            notify("Couldn't save", String(e));
          return false;
        },
      );

  const move = moveFor(exercise);
  const shape = moveOf(move);
  const open = Math.max(0.28, (height - 462 - insets.bottom) / height);
  const window = Math.round(height * open);
  const heat = crew.heatOf(me.id);
  const scene = useMemo<Scene>(() => {
    const standing = rep === null && (resting !== null || !entry);
    const doing = moveOf(rep ?? move);
    const tall = standing ? 1.9 : (doing.tall ?? 1.9);
    return {
      room,
      camera: {
        at: [0, tall / 2 - 0.02, 0],
        height: tall + 0.12,
        width: 1.75,
        pitch: 0.12,
      },
      // A record's plate takes the bottom of the window, so you stand above it.
      inset: {
        top: insets.top + 78,
        bottom: height - window + (record ? 88 : 4),
      },
      floor: { radius: 1.25 },
      figures: [
        {
          id: me.id,
          person: me,
          at: [0, 0],
          heat,
          move: standing ? (resting ? "rest" : "idle") : (rep ?? move),
          yaw: standing ? 0 : doing.yaw,
          ring: resting ? { progress: resting.left, tone: "heat" } : null,
        },
      ],
    };
  }, [
    entry,
    heat,
    height,
    insets.top,
    me,
    move,
    record,
    rep,
    resting,
    room,
    window,
  ]);
  useScene(scene);

  const goTo = (e: EntryView) => {
    if (e.id === entry?.id) return;
    Haptic.arrive();
    stage.unspin(me.id);
    setRep(null);
    setEntryId(e.id);
    setSetId(null);
  };
  const goBy = (d: -1 | 1) => {
    const i = entry ? view.entries.indexOf(entry) : -1;
    const e = view.entries[i + d];
    if (e) goTo(e);
    else Haptic.refuse();
  };

  const busy = useRef(false);
  const log = () => {
    if (!entry || !current || busy.current) return;
    const set = current;
    // Nothing to log yet: ask for the number instead of saving a set without it.
    const missing =
      set.completedAt !== null
        ? undefined
        : fields.weight &&
            (set.weightG ?? hint?.weightG) == null &&
            !saving.current.has(`weight ${set.id}`)
          ? "weight"
          : fields.reps &&
              (set.reps ?? hint?.reps) == null &&
              !saving.current.has(`reps ${set.id}`)
            ? "reps"
            : undefined;
    if (missing) {
      Haptic.refuse();
      return setAsk((a) => ({ ...a, [missing]: a[missing] + 1 }));
    }
    if (set.completedAt !== null) {
      busy.current = true;
      Haptic.undo();
      void write((tx) => app.actions.uncompleteSet(tx, set.id)).finally(() => {
        busy.current = false;
      });
      return;
    }
    busy.current = true;
    // The body answers now. Saving happens behind it.
    Haptic.log();
    setLogging(set.id);
    if (!stage.calm) setRep(move);
    stage.play(me.id, move, shape.cycle ? 0.85 : 1.5, shape.cycle ? 3 : 1);
    stage.pump(
      me.id,
      (exercise?.primaryMuscles ?? []).map(muscleIndex).filter((i) => i >= 0),
    );
    const at = entry.sets.indexOf(set);
    const seconds = restSecondsAfter(
      entry.sets.map((s) => s.type),
      at,
      entry.restSeconds,
    );
    const out: { earned: PrKind[] | null; row: SetRow | null } = {
      earned: null,
      row: null,
    };
    void write(
      async (tx) => {
        out.earned = await app.actions.completeSet(
          tx,
          set.id,
          new Date().toISOString(),
        );
        out.row = await tx.getSet(set.id);
      },
      () => {
        if (out.earned === null) return;
        if (seconds === null) rest.stop();
        else rest.start(seconds);
      },
    ).then((saved) => {
      busy.current = false;
      setLogging(null);
      // Null: it was already done, so nothing new happened.
      if (!saved || out.earned === null) return;
      setSetId(null);
      // Done with this lift: follow the session on to the next one.
      if (!entry.sets.some((s) => s.id !== set.id && s.completedAt === null))
        setEntryId(null);
      if (out.earned.length > 0) {
        Haptic.success();
        setRep(null);
        stage.play(me.id, "cheer", 0.7, 3);
        setRecord({
          title: prBannerTitle(out.earned),
          value: setValueLabel(
            {
              weightG: out.row?.weightG ?? null,
              reps: out.row?.reps ?? null,
              durationS: null,
              distanceM: null,
            },
            app.weightUnit,
          ),
          n: Date.now(),
        });
      }
    });
  };

  const discardNow = () => {
    drafts.drop();
    leaving.current = true;
    void write((tx) => edits.discard(tx, view.id)).then((saved) => {
      if (saved) return navigation.isFocused() && router.dismissTo("/");
      leaving.current = false;
      drafts.keep();
    });
  };
  const discard = () =>
    void confirmAction({
      title: "Discard workout?",
      message:
        p.done > 0
          ? `Deletes ${countLabel(p.done, "logged set")}. You can't undo this.`
          : "Nothing is logged yet.",
      confirm: "Discard",
      destructive: true,
    }).then((ok) => ok && discardNow());
  const finish = () => {
    const go = () => {
      if (leaving.current) return;
      leaving.current = true;
      drafts.flush();
      void write((tx) =>
        app.actions.finishWorkout(tx, view.id, new Date().toISOString()),
      ).then((saved) => {
        if (!saved) {
          leaving.current = false;
          return;
        }
        // You may have opened something else while it saved.
        if (!navigation.isFocused()) return;
        router.replace({
          pathname: "/history/[id]",
          params: { id: view.id, fresh: "1" },
        } as unknown as Href);
      });
    };
    if (p.done === 0) return discard();
    if (p.toDrop === 0) return go();
    void confirmAction({
      title: "Finish?",
      message: `Drops ${countLabel(p.toDrop, "set")} you didn't do.`,
      confirm: "Finish",
      cancel: "Keep going",
    }).then((ok) => ok && go());
  };
  const removeEntry = (e: EntryView) => {
    const done = e.sets.filter((s) => s.completedAt !== null).length;
    const go = () => {
      setEntryId(null);
      void write((tx) => edits.removeEntry(tx, e.id));
    };
    if (done === 0) return go();
    void confirmAction({
      title: `Remove ${name}?`,
      message: `Deletes its ${countLabel(done, "logged set")}.`,
      confirm: "Remove",
      destructive: true,
    }).then((ok) => ok && go());
  };
  const deleteSet = (s: SetRow) => {
    const go = () => {
      setSetId(null);
      void write((tx) => edits.deleteSet(tx, s.id));
    };
    if (s.completedAt === null) return go();
    void confirmAction({
      title: "Delete this set?",
      message: "It's logged. You can't undo this.",
      confirm: "Delete",
      destructive: true,
    }).then((ok) => ok && go());
  };
  const reorder = (d: -1 | 1) => {
    const order =
      entry &&
      moveEntry(
        view.entries.map((e) => e.id),
        entry.id,
        d,
      );
    if (order) void write((tx) => edits.reorder(tx, view.id, order));
  };
  const addLift = () =>
    router.push({ pathname: "/exercises", params: { workoutId: view.id } });

  const index = entry && current ? entry.sets.indexOf(current) : -1;
  const hint =
    entry && index >= 0
      ? suggestionFor(index, entry.sets, entry.lastTime)
      : null;
  /** Saves a dial's number, and remembers it's on its way until the screen has it. */
  const commit = (
    field: "weight" | "reps",
    id: Uuid,
    save: (tx: SyncStoreTx) => Promise<unknown>,
  ) => {
    const key = `${field} ${id}`;
    saving.current.add(key);
    return write(save).finally(() => saving.current.delete(key));
  };
  const fields = setFields(exercise?.kind ?? "weightReps");
  /** The set before this one, where a dial with no number starts. */
  const before = index > 0 ? entry?.sets[index - 1] : undefined;
  const labels = entry ? setLabels(entry.sets.map((s) => s.type)) : [];
  const unit = app.weightUnit;
  const steps = stepSizes(exercise?.equipment ?? null, unit);
  const grams = current?.weightG ?? hint?.weightG ?? 0;
  const reps = current?.reps ?? hint?.reps ?? 0;
  const barbell = exercise?.equipment === "barbell";
  const isDone = current?.completedAt != null;
  const volume = view.entries
    .flatMap((e) => e.sets)
    .reduce(
      (n, s) =>
        s.completedAt !== null && (s.weightG ?? 0) > 0 && (s.reps ?? 0) > 0
          ? n + (s.weightG ?? 0) * (s.reps ?? 0)
          : n,
      0,
    );
  const menuSet =
    menu?.kind === "set"
      ? entry?.sets.find((s) => s.id === menu.setId)
      : undefined;

  const swipe = useRef(goBy);
  swipe.current = goBy;
  // A browser still clicks what a swipe started on. A phone cancels it by itself.
  const swipedAt = useRef(0);
  const pan = useRef(
    PanResponder.create({
      onMoveShouldSetPanResponder: (_, g) =>
        Math.abs(g.dx) > 14 && Math.abs(g.dx) > Math.abs(g.dy) * 1.5,
      onPanResponderRelease: (_, g) => {
        swipedAt.current = Date.now();
        if (Math.abs(g.dx) > 40) swipe.current(g.dx < 0 ? 1 : -1);
      },
    }),
  ).current;

  return (
    <InRoom person={me}>
      <View style={{ height: window }}>
        <BodyTouch
          id={me.id}
          style={styles.fill}
          label={`You, ${exercise ? `doing ${name}` : "ready"}${resting ? ", resting" : ""}`}
          onMuscle={(m) => {
            Haptic.touch();
            stage.pump(me.id, [m], 0.5);
          }}
        />
        {record && (
          <Press
            key={record.n}
            label={`${record.title}, ${record.value}. Dismiss`}
            onPress={() => setRecord(null)}
            style={styles.record}
          >
            <Icon name="peak" size={38} color={ON_HEAT} weight={3} />
            <View style={styles.fill}>
              <T as="big" style={{ color: ON_HEAT }}>
                {record.value}
              </T>
              <T
                as="small"
                style={{ color: ON_HEAT }}
                accessibilityRole="alert"
              >
                {record.title}
              </T>
            </View>
          </Press>
        )}
      </View>
      <View style={[styles.top, { top: insets.top + 8 }]}>
        <Key
          icon="leave"
          label="Leave the workout running"
          haptic="arrive"
          onPress={() => router.dismissTo("/")}
        />
        <Session
          view={view}
          at={entry?.id ?? null}
          onPick={goTo}
          onAdd={addLift}
          customById={catalog.customById}
        />
        <Key
          icon="flag"
          label="Finish workout"
          haptic={null}
          tone={p.done > 0 && p.toDrop === 0 ? "solid" : "pad"}
          onPress={finish}
        />
      </View>

      <Floor bottom={insets.bottom + 14}>
        <View style={styles.panel}>
          <View style={styles.status}>
            {resting ? (
              <RestRow />
            ) : (
              <>
                <WorkoutClock startedAt={view.startedAt} />
                <T
                  as="small"
                  tone="soft"
                  style={{ flex: 1 }}
                  accessibilityLabel={`${p.done} of ${p.total} sets done${volume > 0 ? `, ${volumeLabel(volume, unit)}` : ""}`}
                >
                  {`${p.done}/${p.total}`}
                  {volume > 0 ? `   ${volumeLabel(volume, unit)}` : ""}
                </T>
              </>
            )}
            <Key
              icon="more"
              label="Lift and workout options"
              size={44}
              tone="bare"
              onPress={() => setMenu({ kind: "lift" })}
            />
          </View>

          {!entry ? (
            <Empty
              onAdd={addLift}
              recent={catalog.recentIds}
              onQuick={(id) =>
                void write((tx) =>
                  app.actions.addExercise(tx, view.id, id, {
                    entryId: app.newId(),
                    setId: app.newId(),
                  }),
                )
              }
              customById={catalog.customById}
            />
          ) : (
            <>
              <View {...pan.panHandlers}>
                <Press
                  label={name}
                  hint="Opens its page"
                  give={0.98}
                  onPress={() => {
                    if (Date.now() - swipedAt.current < 80) return;
                    router.push({
                      pathname: "/exercises/[id]",
                      params: { id: entry.exerciseId },
                    });
                  }}
                  style={styles.name}
                >
                  <T
                    as="num"
                    numberOfLines={1}
                    style={{ flex: 1, fontSize: 22, lineHeight: 28 }}
                  >
                    {name.replace(/ - .*$/, "")}
                  </T>
                  <Icon name="next" size={18} color={room.soft} />
                </Press>
              </View>
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                style={styles.setsBox}
                contentContainerStyle={styles.sets}
              >
                {entry.sets.map((s, i) => (
                  <SetToken
                    key={s.id}
                    set={s}
                    label={labels[i] ?? ""}
                    done={s.completedAt !== null || s.id === logging}
                    on={s.id === current?.id}
                    text={setValueLabel(
                      {
                        weightG:
                          s.weightG ??
                          (s.id === logging
                            ? (suggestionFor(i, entry.sets, entry.lastTime)
                                ?.weightG ?? null)
                            : null),
                        reps:
                          s.reps ??
                          (s.id === logging
                            ? (suggestionFor(i, entry.sets, entry.lastTime)
                                ?.reps ?? null)
                            : null),
                        durationS: null,
                        distanceM: null,
                      },
                      unit,
                    ).replace(` ${unit}`, "")}
                    onPress={() =>
                      s.id === current?.id
                        ? setMenu({ kind: "set", setId: s.id })
                        : setSetId(s.id)
                    }
                  />
                ))}
                <Key
                  icon="plus"
                  label="Add set"
                  size={44}
                  onPress={() =>
                    void write((tx) =>
                      app.actions.addSet(tx, entry.id, app.newId()),
                    )
                  }
                />
              </ScrollView>
              <View style={styles.dials}>
                {/* One pair of dials, centred under the body. A per-side lift gets a pair under each arm. */}
                {current && fields.weight && (
                  <Dial
                    key={`w${current.id}`}
                    name={`Weight in ${unit}`}
                    ask={ask.weight}
                    from={hint?.from.weight}
                    start={before?.weightG ?? undefined}
                    value={grams}
                    suggested={current.weightG === null}
                    unit={unit}
                    aside={
                      barbell && grams > 0
                        ? `${platesPerSide(gramsToUnit(grams, unit), unit)} a side`
                        : null
                    }
                    format={(g) =>
                      g === 0 && current.weightG === null
                        ? "–"
                        : String(gramsToUnit(g, unit))
                    }
                    step={(g, n) =>
                      Math.max(
                        0,
                        Math.min(
                          MAX_GRAMS,
                          n === 0
                            ? g
                            : Math.round(
                                unitToGrams(
                                  Math.max(
                                    0,
                                    gramsToUnit(g, unit) + n * steps.small,
                                  ),
                                  unit,
                                ),
                              ),
                        ),
                      )
                    }
                    feel={(a, b) =>
                      stepHaptic(a, b, {
                        barbell,
                        lastTimeGrams: hint?.weightG ?? null,
                        unit,
                      })
                    }
                    parse={(t) => {
                      const v = Number(t);
                      return t.trim() === "" || !Number.isFinite(v)
                        ? null
                        : Math.max(
                            0,
                            Math.min(
                              MAX_GRAMS,
                              Math.round(unitToGrams(v, unit)),
                            ),
                          );
                    }}
                    decimal
                    onCommit={(g) =>
                      commit("weight", current.id, (tx) =>
                        app.actions.setWeight(tx, current.id, g),
                      )
                    }
                  />
                )}
                {current && fields.reps && (
                  <Dial
                    key={`r${current.id}`}
                    name="Reps"
                    ask={ask.reps}
                    from={hint?.from.reps}
                    start={before?.reps ?? 8}
                    value={reps}
                    suggested={current.reps === null}
                    unit="reps"
                    format={(r) =>
                      r === 0 && current.reps === null ? "–" : String(r)
                    }
                    step={(r, n) => Math.max(0, Math.min(1000, r + n))}
                    feel={(_, b) => (b === hint?.reps ? "confirm" : "tick")}
                    parse={(t) =>
                      t.trim() === "" || !Number.isFinite(Number(t))
                        ? null
                        : Math.max(0, Math.min(1000, Math.round(Number(t))))
                    }
                    decimal={false}
                    onCommit={(r) =>
                      commit("reps", current.id, (tx) =>
                        app.actions.setReps(tx, current.id, r),
                      )
                    }
                  />
                )}
              </View>
              {p.total > 0 && p.toDrop === 0 && !picked ? (
                <Done
                  onMore={() =>
                    void write((tx) =>
                      app.actions.addSet(tx, entry.id, app.newId()),
                    )
                  }
                  onFinish={finish}
                />
              ) : (
                <Bar
                  tall
                  tone={isDone ? "pad" : "heat"}
                  icon={isDone ? "close" : "check"}
                  label={
                    isDone
                      ? "Not done"
                      : (labels[index] ?? "").match(/^\d+$/)
                        ? `Set ${labels[index]}`
                        : (SET_TYPE_LABELS[current?.type as KnownSetType] ??
                          "Set")
                  }
                  spoken={
                    isDone
                      ? `Mark set ${labels[index]} not done`
                      : `Log set ${labels[index]}`
                  }
                  haptic={null}
                  disabled={!current}
                  onPress={log}
                />
              )}
            </>
          )}
        </View>
      </Floor>

      <Sheet
        visible={menu !== null}
        onClose={() => setMenu(null)}
        title={
          menu?.kind === "set"
            ? `${SET_TYPE_LABELS[menuSet?.type as KnownSetType] ?? "Set"} ${labels[entry?.sets.indexOf(menuSet as SetRow) ?? -1] ?? ""}`
            : entry
              ? name
              : undefined
        }
      >
        {menu?.kind === "set" && menuSet ? (
          <>
            {SET_TYPES.map((t) => (
              <Act
                key={t}
                label={SET_TYPE_LABELS[t]}
                right={{ normal: "1", warmup: "W", drop: "D", failure: "F" }[t]}
                selected={menuSet.type === t}
                onPress={() => {
                  setMenu(null);
                  if (menuSet.type !== t)
                    void write((tx) => edits.setType(tx, menuSet.id, t));
                }}
              />
            ))}
            <Act
              icon="trash"
              label="Delete set"
              danger
              onPress={() => {
                setMenu(null);
                deleteSet(menuSet);
              }}
            />
          </>
        ) : null}
        {menu?.kind === "lift" ? (
          <>
            {entry && (
              <>
                <View style={styles.pair}>
                  <View style={styles.fill}>
                    <Act
                      icon="back"
                      label="Earlier"
                      spoken={`Move ${name} earlier`}
                      disabled={view.entries.indexOf(entry) <= 0}
                      onPress={() => reorder(-1)}
                    />
                  </View>
                  <View style={styles.fill}>
                    <Act
                      icon="next"
                      label="Later"
                      spoken={`Move ${name} later`}
                      disabled={
                        view.entries.indexOf(entry) >= view.entries.length - 1
                      }
                      onPress={() => reorder(1)}
                    />
                  </View>
                </View>
                <ScrollView
                  horizontal
                  showsHorizontalScrollIndicator={false}
                  contentContainerStyle={styles.sets}
                  accessibilityLabel="Rest after each set"
                >
                  {REST_OPTIONS.map((s) => (
                    <Token
                      key={String(s)}
                      icon="clock"
                      role="radio"
                      label={restLabel(s)}
                      spoken={`Rest ${restLabel(s)}`}
                      selected={entry.restSeconds === s}
                      onPress={() =>
                        void write((tx) =>
                          edits.entryMeta(tx, entry.id, { restSeconds: s }),
                        )
                      }
                    />
                  ))}
                </ScrollView>
                <NoteField
                  key={entry.id}
                  value={entry.notes ?? ""}
                  label="Note for this lift"
                  drafts={drafts}
                  onCommit={(t) =>
                    write(async (tx) => {
                      if (await tx.getEntry(entry.id))
                        await edits.entryMeta(tx, entry.id, {
                          notes: cleanNotes(t),
                        });
                    })
                  }
                />
                <Act
                  icon="trash"
                  label="Remove lift"
                  spoken={`Remove ${name}`}
                  danger
                  onPress={() => {
                    setMenu(null);
                    removeEntry(entry);
                  }}
                />
              </>
            )}
            <T as="title" style={{ marginTop: 14 }}>
              Workout
            </T>
            <TitleField
              value={view.title}
              drafts={drafts}
              onCommit={(title) =>
                write((tx) => edits.meta(tx, view.id, { title }))
              }
            />
            <NoteField
              value={view.notes ?? ""}
              label="Workout note"
              drafts={drafts}
              onCommit={(t) =>
                write((tx) => edits.meta(tx, view.id, { notes: cleanNotes(t) }))
              }
            />
            <Act
              icon="trash"
              label="Discard workout"
              danger
              onPress={() => {
                setMenu(null);
                discard();
              }}
            />
          </>
        ) : null}
      </Sheet>
    </InRoom>
  );
}

/** A second press on "Set 3" must not land on what takes its place. */
const SETTLE_MS = 900;

/** Everything is logged: one more, or done. */
function Done({
  onMore,
  onFinish,
}: {
  onMore: () => void;
  onFinish: () => void;
}) {
  const since = useRef(Date.now());
  const ready = (go: () => void) => () => {
    if (Date.now() - since.current > SETTLE_MS) go();
  };
  return (
    <View style={styles.pair}>
      <Key icon="plus" label="One more set" size={84} onPress={ready(onMore)} />
      <View style={styles.fill}>
        <Bar
          tall
          icon="flag"
          label="Finish"
          onPress={ready(onFinish)}
          haptic="confirm"
        />
      </View>
    </View>
  );
}

/** The session as a line of bodies, each lit where that lift works, ringed by its done sets. */
function Session({
  view,
  at,
  onPick,
  onAdd,
  customById,
}: {
  view: WorkoutView;
  at: Uuid | null;
  onPick: (e: EntryView) => void;
  onAdd: () => void;
  customById: Parameters<typeof resolveExercise>[1];
}) {
  const room = useRoom();
  const { me } = useCrew();
  const scroll = useRef<ScrollViewInstance>(null);
  const index = view.entries.findIndex((e) => e.id === at);
  useEffect(() => {
    scroll.current?.scrollTo({
      x: Math.max(0, index * 62 - 90),
      animated: true,
    });
  }, [index]);
  const r = 25;
  const round = 2 * Math.PI * r;
  return (
    <ScrollView
      ref={scroll}
      horizontal
      showsHorizontalScrollIndicator={false}
      style={styles.fill}
      contentContainerStyle={styles.session}
    >
      {view.entries.map((e) => {
        const x = resolveExercise(e.exerciseId, customById);
        const done = e.sets.filter((s) => s.completedAt !== null).length;
        const on = e.id === at;
        return (
          <Press
            key={e.id}
            label={`${x?.name ?? "Unknown exercise"}, ${done} of ${e.sets.length} sets done`}
            selected={on}
            haptic={null}
            onPress={() => onPick(e)}
            style={[
              styles.lift,
              { backgroundColor: on ? room.solid : room.pad },
            ]}
          >
            <MiniBody person={me} heat={heatForExercise(x)} size={36} crop />
            <Svg width={56} height={56} style={StyleSheet.absoluteFill}>
              <Circle
                cx={28}
                cy={28}
                r={r}
                fill="none"
                stroke={HEAT}
                strokeWidth={4.5}
                strokeDasharray={`${round}`}
                strokeDashoffset={
                  round * (1 - (e.sets.length > 0 ? done / e.sets.length : 0))
                }
                transform="rotate(-90 28 28)"
              />
            </Svg>
          </Press>
        );
      })}
      <Key icon="plus" label="Add exercise" size={56} onPress={onAdd} />
    </ScrollView>
  );
}

function SetToken({
  set,
  label,
  done,
  on,
  text,
  onPress,
}: {
  set: SetRow;
  label: string;
  done: boolean;
  on: boolean;
  text: string;
  onPress: () => void;
}) {
  const room = useRoom();
  const type = SET_TYPE_LABELS[set.type as KnownSetType] ?? "Set";
  return (
    <Press
      label={`${type} ${label}${done ? `, done, ${text}` : ""}${set.prKinds.length > 0 ? ", record" : ""}`}
      hint={on ? "Set type and delete" : "Selects it"}
      selected={on}
      onPress={onPress}
      style={[
        styles.set,
        {
          backgroundColor: done ? HEAT : room.pad,
          borderColor: on ? room.ink : done ? HEAT : room.pad,
        },
      ]}
    >
      {done && set.prKinds.length > 0 && (
        <Icon name="peak" size={16} color={ON_HEAT} weight={3} />
      )}
      <T as="num" tone={done ? "onHeat" : "ink"} style={{ fontSize: 16 }}>
        {done
          ? label.match(/^\d+$/)
            ? text || "✓"
            : `${label} ${text}`
          : label}
      </T>
    </Press>
  );
}

function RestRow() {
  const resting = useRest();
  if (!resting) return null;
  const over = resting.phase !== "resting";
  return (
    <>
      <View
        style={styles.fill}
        accessible
        accessibilityLabel={`${{ resting: "Resting", ready: "Ready", over: "Rest over" }[resting.phase]}, ${resting.label}`}
      >
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <T as="big" tone={over ? "heat" : "ink"}>
            {resting.phase === "ready" ? "0:00" : resting.label}
          </T>
          {resting.phase === "ready" && (
            <T as="small" tone="heat">
              go
            </T>
          )}
        </View>
      </View>
      <Token
        label="−15"
        spoken="15 seconds less"
        onPress={() => rest.add(-15)}
      />
      <Token
        label="+15"
        spoken="15 seconds more"
        onPress={() => rest.add(15)}
      />
      <Key
        icon="skip"
        label="Skip rest"
        size={44}
        onPress={() => rest.stop()}
      />
    </>
  );
}

function Empty({
  onAdd,
  recent,
  onQuick,
  customById,
}: {
  onAdd: () => void;
  recent: readonly Uuid[];
  onQuick: (id: Uuid) => void;
  customById: Parameters<typeof resolveExercise>[1];
}) {
  const { me } = useCrew();
  const room = useRoom();
  const quick = recent.slice(0, 6).flatMap((id) => {
    const e = resolveExercise(id, customById);
    return e && !e.archived ? [e] : [];
  });
  return (
    <View style={{ gap: 14 }}>
      <View style={styles.quick}>
        {quick.map((e) => (
          <Press
            key={e.id}
            label={`Add ${e.name}`}
            haptic="confirm"
            onPress={() => onQuick(e.id)}
            style={[styles.quickOne, { backgroundColor: room.pad }]}
          >
            <MiniBody person={me} heat={heatForExercise(e)} size={64} crop />
            <T as="small" numberOfLines={2} style={{ textAlign: "center" }}>
              {e.name.replace(/ - .*$/, "")}
            </T>
          </Press>
        ))}
      </View>
      <Bar
        tall
        icon="plus"
        label="Exercise"
        spoken="Add exercise"
        onPress={onAdd}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  top: {
    position: "absolute",
    left: 14,
    right: 14,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  session: {
    gap: 6,
    alignItems: "center",
    paddingVertical: 2,
    flexGrow: 1,
    justifyContent: "center",
  },
  lift: {
    width: 56,
    height: 56,
    borderRadius: 28,
    alignItems: "center",
    justifyContent: "center",
    overflow: "hidden",
  },
  panel: { gap: 10 },
  status: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    minHeight: 44,
  },
  name: { flexDirection: "row", alignItems: "center", gap: 8, minHeight: 36 },
  setsBox: { marginHorizontal: -18, flexGrow: 0 },
  sets: { gap: 8, paddingHorizontal: 18, alignItems: "center" },
  set: {
    minWidth: 48,
    minHeight: 46,
    borderRadius: 23,
    borderWidth: 3,
    paddingHorizontal: 13,
    flexDirection: "row",
    gap: 4,
    alignItems: "center",
    justifyContent: "center",
  },
  dials: { flexDirection: "row", gap: 10, minHeight: 0 },
  record: {
    position: "absolute",
    left: 18,
    right: 18,
    bottom: 12,
    flexDirection: "row",
    alignItems: "center",
    gap: 14,
    paddingHorizontal: 18,
    paddingVertical: 12,
    borderRadius: 26,
    backgroundColor: HEAT,
  },
  pair: { flexDirection: "row", gap: 10 },
  quick: { flexDirection: "row", flexWrap: "wrap", gap: 10 },
  quickOne: {
    width: 108,
    minHeight: 118,
    borderRadius: 28,
    alignItems: "center",
    justifyContent: "center",
    padding: 8,
    gap: 4,
  },
});
