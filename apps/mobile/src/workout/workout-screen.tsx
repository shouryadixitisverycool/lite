import {
  DEFAULT_REST_SECONDS,
  type ExerciseItem,
  epley1RM,
  formatWeight,
  type PrKind,
  type RestPhase,
  resolveExercise,
  restSecondsAfter,
  type SetType,
  type SyncStoreTx,
  startRest,
  type Uuid,
} from "@lite/core";
import { useNavigation, useRouter } from "expo-router";
import { useEffect, useMemo, useRef, useState } from "react";
import { Pressable, ScrollView, useWindowDimensions, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useAppStore } from "@/data/app-store";
import type { ExerciseCatalog } from "@/exercises/use-exercise-catalog";
import { countLabel, oneRmLabel } from "@/friends/stats";
import {
  type KnownSetType,
  prPillLabel,
  SET_TYPE_LABELS,
  SET_TYPES,
} from "@/history/logic";
import { displayNodes } from "@/iron/display";
import { equipmentGlyph, Glyph, type GlyphName } from "@/iron/glyph";
import { Detents, IconButton, Pad, useInView } from "@/iron/kit";
import { bare, heft, loadColor, PLATES } from "@/iron/load";
import { type LoaderMode, useLoader } from "@/iron/loader";
import { prBell, restPlate } from "@/iron/props";
import { Choice, Sheet } from "@/iron/sheet";
import { type NodeSpec, stage } from "@/iron/stage";
import { usePan } from "@/iron/use-pan";
import { useStage } from "@/iron/use-stage";
import { confirmAction, notify } from "@/settings/confirm";
import { useMounted } from "@/settings/hooks";
import { Haptic } from "@/ui/haptic";
import { Text, themedStyles, useColors } from "@/ui/theme";
import { useBack } from "@/ui/use-back";
import { NotesInput, useDrafts } from "./components";
import { cleanNotes, workoutEdits } from "./edits";
import { carried, hintFor, inFront, progress, setLabels } from "./logic";
import { Overview } from "./overview";
import type { EntryView, SetRow, WorkoutView } from "./read-workout";
import {
  getSession,
  REST_NAMES,
  setSession,
  useRest,
  useSession,
} from "./session";
import { WorkoutFinishedError } from "./set-actions";

const now = () => new Date().toISOString();

/** How long the PR bell hangs around before it's hauled back up. */
const PR_MS = 6000;
/** The bar sits on the hooks this long before the rest plate drops in. */
const RACKED_MS = 650;
/** One press, one set: a second tap this soon is a bounce. */
const BOUNCE_MS = 500;

interface PrMoment {
  setId: Uuid;
  kinds: PrKind[];
  at: number;
}

type SheetState =
  | { kind: "overview" }
  | { kind: "entry"; entryId: Uuid }
  | { kind: "set"; setId: Uuid }
  | null;

/**
 * One exercise at a time, with its real equipment. Load it, press the pad,
 * and the set is done. The next set is already on the bar.
 */
export function WorkoutScreen({
  view,
  refresh,
  catalog,
}: {
  view: WorkoutView;
  refresh: () => Promise<void>;
  catalog: Pick<ExerciseCatalog, "customById">;
}) {
  const styles = useStyles();
  const c = useColors();
  const app = useAppStore();
  const router = useRouter();
  const navigation = useNavigation();
  const { width, height } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const edits = workoutEdits(app);
  const drafts = useDrafts();
  const { rest, at } = useSession();
  const setAt = (to: typeof at) => setSession({ at: to });
  const restNow = useRest(rest);

  const [sheet, setSheet] = useState<SheetState>(null);
  const [mode, setMode] = useState<LoaderMode>(rest ? "back" : "front");
  const [pr, setPr] = useState<PrMoment | null>(null);
  // Set synchronously, so a second Finish before the re-read can't push the summary twice.
  const finishing = useRef(false);
  const busy = useRef(false);
  const mounted = useMounted();
  const settle = useRef<ReturnType<typeof setTimeout> | null>(null);
  const unsettle = () => {
    clearTimeout(settle.current ?? undefined);
    settle.current = null;
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: only when it closes
  useEffect(() => unsettle, []);
  const pressedAt = useRef(0);
  // Counts the times you took over, so a set that's still landing leaves your pick alone.
  const hands = useRef(0);
  const takeOver = () => {
    hands.current++;
    unsettle();
  };

  const write = (
    fn: (tx: SyncStoreTx) => Promise<unknown>,
    /** Runs as soon as it's saved, before the screen reads it back. */
    onSaved?: () => void,
  ) =>
    app.store
      .transaction(fn)
      .then(onSaved)
      .then(() => app.sync.trigger("local_write"))
      .then(refresh)
      .then(
        () => true,
        (e: unknown) => {
          // A tap queued behind Finish. The finish already re-read the screen.
          if (e instanceof WorkoutFinishedError) return false;
          notify("Couldn't save", String(e));
          return false;
        },
      );

  const p = progress(view.entries);
  const itemOf = (entry: EntryView | undefined): ExerciseItem | null =>
    entry ? resolveExercise(entry.exerciseId, catalog.customById) : null;
  const nameOf = (entry: EntryView | undefined) =>
    itemOf(entry)?.name ?? "Unknown exercise";

  // Where you are: the exercise you picked, or the one with the next set.
  const start = inFront(view.entries, at);
  const { entry, set, setIndex: setAtIndex, hint } = start;
  const index = entry ? view.entries.indexOf(entry) : -1;
  const { strip, place } = useInView(set?.id);
  const done = set?.completedAt != null;
  const item = itemOf(entry);
  const equipment = item?.equipment ?? null;
  // Planks and runs are done without any.
  const countsReps =
    item !== null &&
    !["duration", "weightDuration", "distanceDuration"].includes(item.kind);

  // Everything is measured from the pad up, so the thumb's half never moves.
  const padTop = height - insets.bottom - 14 - 78;
  const tokensTop = padTop - 70;
  const tray = tokensTop - 54;
  const headTop = insets.top + 50;
  const box = useMemo(
    () => ({ width, top: headTop + 68, tray }),
    [width, headTop, tray],
  );

  const loader = useLoader({
    id: set?.id ?? "none",
    equipment,
    unit: app.weightUnit,
    grams: start.grams,
    reps: start.reps,
    lastGrams: hint?.weightG ?? null,
    mode,
    box,
    onWeight: (grams) =>
      set && write((tx) => app.actions.setWeight(tx, set.id, grams)),
    onReps: (delta) =>
      set && write((tx) => app.actions.addReps(tx, set.id, delta, start.reps)),
    onTouch: () => {
      takeOver();
      setMode("front");
    },
  });

  const resting = rest !== null && mode === "back";
  const prSet = pr
    ? view.entries.flatMap((e) => e.sets).find((s) => s.id === pr.setId)
    : undefined;
  // It celebrates a set that's still done and still holds the record.
  const prLive =
    pr !== null &&
    prSet !== undefined &&
    prSet.completedAt !== null &&
    prSet.prKinds.length > 0;
  const prGone = pr !== null && !prLive;
  useEffect(() => {
    if (!pr) return;
    if (prGone) return setPr(null);
    const t = setTimeout(() => setPr(null), PR_MS);
    return () => clearTimeout(t);
  }, [pr, prGone]);

  const mid = (box.top + tray) / 2;
  const plates = PLATES[app.weightUnit];
  const restSpec =
    plates.find((s) => s.color === loadColor(loader.grams, app.weightUnit)) ??
    (plates[0] as (typeof plates)[number]);
  const phase = restNow?.phase;
  // Outside the plate, so adding time doesn't make it jump.
  const spin = useRef({ turn: 0, last: 0 });
  // Rebuilt only when the timer changes, or the plate would start over on every tick.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the phase decides whether it still wobbles
  const spinning = useMemo(
    () =>
      rest
        ? restPlate({
            spec: restSpec,
            pos: [width / 2, mid + 146, 0],
            size: 118 / restSpec.r,
            endsAt: rest.endsAt,
            totalMs: rest.readyMs,
            spin: spin.current,
          })
        : null,
    [rest, restSpec, width, mid, phase],
  );
  const nodes: NodeSpec[] = set
    ? [...loader.nodes]
    : entry
      ? []
      : // The bar you lifted off the rack, waiting for something to do.
        displayNodes({
          equipment: "barbell",
          grams: 0,
          unit: app.weightUnit,
          pos: [width * 0.5, height * 0.38, 0],
          size: width * 0.36,
        });
  if (resting && spinning && !prLive) nodes.push(spinning);
  if (prLive)
    nodes.push(
      prBell({ pos: [width / 2, box.top + 40, 60], size: 168, rungAt: pr.at }),
    );
  useStage(nodes);

  // What the rail shows while you're away.
  const running = useRef<Parameters<typeof setSession>[0]["running"]>(null);
  running.current = entry
    ? {
        workoutId: view.id,
        exercise: nameOf(entry),
        equipment,
        grams: loader.grams,
        reps: loader.reps,
        done: p.done,
        total: p.total,
      }
    : null;

  const park = () => {
    // Left before the bar settled, so it settles now.
    if (settle.current && entry) setAt({ entryId: entry.id, setId: null });
    loader.flush();
    drafts.flush();
    Haptic.rack(heft(loader.grams) * 0.6);
    setSession({
      parked: true,
      running: running.current ?? {
        workoutId: view.id,
        exercise: view.title.trim() || "Workout",
        equipment: null,
        grams: 0,
        reps: 0,
        done: p.done,
        total: p.total,
      },
    });
  };
  // Back steps away from the workout instead of closing the app.
  useBack(() => {
    park();
    return true;
  });

  const goTo = (to: EntryView | undefined, setId: Uuid | null = null) => {
    if (!to) return Haptic.stop();
    loader.flush();
    takeOver();
    setMode((m) => (m === "racked" ? "front" : m));
    if (to.id !== entry?.id) {
      Haptic.click();
      // The bell belongs to the lift you've left.
      setPr(null);
    }
    // Without a set in hand, a finished exercise would send you on to the next.
    const finished = to.sets.every((s) => s.completedAt !== null);
    const last = finished ? (to.sets.at(-1)?.id ?? null) : null;
    setAt({ entryId: to.id, setId: setId ?? last });
  };

  /** The one action. The bar drops and buzzes at once; the save happens behind it. */
  const press = async () => {
    if (!set || !entry || busy.current) return;
    if (Date.now() - pressedAt.current < BOUNCE_MS) return;
    if (!done && loader.reps === 0 && countsReps) {
      setMode("front");
      return loader.askReps();
    }
    pressedAt.current = Date.now();
    busy.current = true;
    takeOver();
    const hand = hands.current;
    try {
      loader.flush();
      if (done) {
        Haptic.lift(heft(loader.grams));
        await write((tx) => app.actions.uncompleteSet(tx, set.id));
        setAt({ entryId: entry.id, setId: set.id });
        setMode("front");
        return;
      }
      const seconds = restSecondsAfter(
        entry.sets.map((s) => s.type),
        setAtIndex,
        entry.restSeconds,
      );
      Haptic.rack(heft(loader.grams));
      setMode("racked");
      const out: { earned: PrKind[] | null } = { earned: null };
      const from = getSession().at;
      const left = entry.sets.some(
        (s) => s.id !== set.id && s.completedAt === null,
      );
      // Null: a second tap on a set that was already done. No bell, no new rest.
      const rested = () => {
        if (out.earned === null) return;
        setSession({
          rest: seconds === null ? null : startRest(Date.now(), seconds),
        });
        // You've picked something else since.
        if (getSession().at !== from) return;
        // An exercise's last set stays in the rack for a moment before the workout moves on.
        const linger = !left && mounted.current && hands.current === hand;
        setAt({ entryId: entry.id, setId: linger ? set.id : null });
      };
      const saved = await write(async (tx) => {
        // What's on the bar is what's logged, also when there was no last time to fill it in.
        if (set.weightG === null && hint?.weightG == null && loader.grams > 0)
          await app.actions.setWeight(tx, set.id, loader.grams);
        if (set.reps === null && hint?.reps == null)
          await app.actions.addReps(tx, set.id, 0, loader.reps);
        out.earned = await app.actions.completeSet(tx, set.id, now());
      }, rested);
      if (!saved || out.earned === null) {
        setMode("front");
        return;
      }
      if (out.earned.length > 0) {
        Haptic.bell();
        setPr({ setId: set.id, kinds: out.earned, at: Date.now() });
      }
      const settled = () => {
        settle.current = null;
        if (getSession().at?.setId === set.id)
          setAt({ entryId: entry.id, setId: null });
      };
      // You've already left, picked something else, or picked up a plate.
      if (!mounted.current || hands.current !== hand) return settled();
      settle.current = setTimeout(() => {
        settled();
        setMode(seconds === null ? "front" : "back");
      }, RACKED_MS);
    } finally {
      busy.current = false;
    }
  };

  const leave = () =>
    setSession({ rest: null, running: null, parked: false, at: null });
  const discard = async () => {
    setSheet(null);
    const ok = await confirmAction({
      title: "Throw this workout away?",
      ...(p.done > 0 && { message: countLabel(p.done, "logged set") }),
      confirm: "Discard",
      destructive: true,
    });
    if (!ok) return;
    // The title and note edits go with the workout.
    drafts.drop();
    if (await write((tx) => edits.discard(tx, view.id))) leave();
    // Still here, so later edits save as usual.
    else drafts.keep();
  };
  const finish = async () => {
    setSheet(null);
    if (p.done === 0) return discard();
    if (
      p.toDrop > 0 &&
      !(await confirmAction({
        title: `Drop ${countLabel(p.toDrop, "set")} you didn't do?`,
        confirm: "Finish",
        cancel: "Keep lifting",
        destructive: true,
      }))
    )
      return;
    if (finishing.current) return;
    finishing.current = true;
    // A title or note typed with the keyboard still up saves first.
    drafts.flush();
    loader.flush();
    if (!(await write((tx) => app.actions.finishWorkout(tx, view.id, now())))) {
      finishing.current = false;
      return;
    }
    Haptic.drop(0.8);
    leave();
    // The pile you lifted is the reward. Skip it if you've already moved on.
    if (navigation.isFocused())
      router.push({
        pathname: "/history/[id]",
        params: { id: view.id, fresh: "1" },
      });
  };
  const removeEntry = async (e: EntryView) => {
    const logged = e.sets.filter((s) => s.completedAt !== null).length;
    if (logged > 0) {
      setSheet(null);
      const ok = await confirmAction({
        title: `Remove ${nameOf(e)}?`,
        message: countLabel(logged, "logged set"),
        confirm: "Remove",
        destructive: true,
      });
      if (!ok) return;
    } else Haptic.drop(0.3);
    void write((tx) => edits.removeEntry(tx, e.id));
  };
  const deleteSet = async (s: SetRow) => {
    setSheet(null);
    // A logged set can hold PRs, and later ones recompute without it.
    if (
      s.completedAt !== null &&
      !(await confirmAction({
        title: "Delete this set?",
        confirm: "Delete",
        destructive: true,
      }))
    )
      return;
    if (s.completedAt === null) Haptic.drop(0.3);
    setAt(entry ? { entryId: entry.id, setId: null } : null);
    void write((tx) => edits.deleteSet(tx, s.id));
  };
  const add = () => {
    setSheet(null);
    loader.flush();
    // Done here, so you come back to what you add.
    if (done && entry) setAt({ entryId: entry.id, setId: null });
    router.push({ pathname: "/exercises", params: { workoutId: view.id } });
  };

  // Sideways over the name and number: the next piece of equipment.
  const sideways = usePan({
    axis: "x",
    onEnd: ({ dx }, cancelled) => {
      if (cancelled || Math.abs(dx) < 50) return;
      goTo(view.entries[index + (dx < 0 ? 1 : -1)]);
    },
  });
  // Straight down, on the bar or anywhere on the floor: slam it.
  const inHand = loader.nodes.filter((n) =>
    n.id.startsWith("pick-")
      ? n.shadow !== undefined
      : /^(bar|belt|clip|plate-.*)$/.test(n.id),
  );
  const slam = usePan({
    axis: "y",
    // A sheet draws over the floor, but its touches still pass through here.
    // The pad and the set strip are for pressing, also with a thumb that slips.
    claim: (_x, y, _dx, dy) =>
      dy > 0 &&
      y < tokensTop &&
      mode === "front" &&
      set !== undefined &&
      !done &&
      !prLive &&
      sheet === null &&
      !loader.typing,
    onMove: ({ dy }) => {
      // The load comes down with your thumb.
      const by = Math.min(90, Math.max(0, dy));
      for (const n of inHand)
        stage.hold(n.id, { pos: [n.pos[0], n.pos[1] + by, n.pos[2]] });
    },
    onEnd: ({ dy, vy }, cancelled) => {
      for (const n of inHand) stage.release(n.id);
      if (!cancelled && (dy > 90 || (dy > 36 && vy > 1))) void press();
    },
  });

  const labels = entry ? setLabels(entry.sets.map((s) => s.type)) : [];
  const allDone = p.total > 0 && p.toDrop === 0;
  // By id: the workout can move on under an open drawer.
  const sheetEntry =
    sheet?.kind === "entry"
      ? view.entries.find((e) => e.id === sheet.entryId)
      : undefined;
  const sheetSet =
    sheet?.kind === "set"
      ? entry?.sets.find((s) => s.id === sheet.setId)
      : undefined;
  const load = `${bare(loader.grams, app.weightUnit)} × ${loader.reps}`;

  return (
    <View style={styles.flex} {...slam}>
      <View style={[styles.top, { top: insets.top + 2 }]}>
        <IconButton
          glyph="down"
          label="Leave the workout running"
          onPress={park}
        />
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.stations}
        >
          {view.entries.map((e) => {
            const on = e.id === entry?.id;
            const left = e.sets.some((s) => s.completedAt === null);
            return (
              <Pressable
                key={e.id}
                onPress={() => goTo(e)}
                accessibilityRole="tab"
                accessibilityState={{ selected: on }}
                accessibilityLabel={nameOf(e)}
                style={styles.station}
              >
                <Glyph
                  name={
                    left
                      ? equipmentGlyph(itemOf(e)?.equipment ?? null)
                      : "check"
                  }
                  size={26}
                  color={on ? c.text : c.muted}
                  weight={on ? 3 : 2}
                />
                {/* One rail with a collar on it, like the tabs: it slides sideways. */}
                <View style={styles.rail} />
                <View style={[styles.under, on && styles.underOn]} />
              </Pressable>
            );
          })}
          {entry && (
            <IconButton
              glyph="plus"
              label="Add exercise"
              tone="muted"
              onPress={add}
            />
          )}
        </ScrollView>
        {rest && restNow && !resting && (
          <Pressable
            onPress={() => setMode("back")}
            accessibilityRole="button"
            accessibilityLabel={`${REST_NAMES[restNow.phase]} ${restNow.label}`}
            style={[
              styles.restTag,
              restNow.phase !== "resting" && { backgroundColor: c.primary },
            ]}
          >
            <Text
              style={[
                styles.restTagText,
                restNow.phase !== "resting" && { color: c.onPrimary },
              ]}
            >
              {restNow.label}
            </Text>
          </Pressable>
        )}
        <IconButton
          glyph="list"
          label="Workout options"
          onPress={() => setSheet({ kind: "overview" })}
        />
      </View>

      {!entry && (
        <Pressable
          onPress={add}
          style={styles.empty}
          accessibilityRole="button"
          accessibilityLabel="Add exercise"
        >
          <Glyph name="plus" size={96} color={c.text} weight={2} />
          <Text style={styles.emptyText}>Exercise</Text>
        </Pressable>
      )}

      {entry && (
        <View {...sideways} style={[styles.head, { top: headTop }]}>
          <Pressable
            onPress={() =>
              router.push({
                pathname: "/exercises/[id]",
                params: { id: entry.exerciseId },
              })
            }
            accessibilityRole="button"
            accessibilityLabel={nameOf(entry)}
            accessibilityHint="Shows its progress"
            style={styles.flex}
          >
            <Text style={styles.name} numberOfLines={1} adjustsFontSizeToFit>
              {nameOf(entry)}
            </Text>
          </Pressable>
          <IconButton
            glyph="more"
            label={`${nameOf(entry)} options`}
            onPress={() => setSheet({ kind: "entry", entryId: entry.id })}
          />
        </View>
      )}

      {set && !resting && !prLive && loader.controls}

      {prLive && prSet && (
        <Pressable
          onPress={() => {
            Haptic.bell();
            setPr({ ...pr, at: Date.now() });
          }}
          onLongPress={() => setPr(null)}
          accessibilityRole="alert"
          accessibilityLiveRegion="assertive"
          accessibilityLabel={`PR: ${pr.kinds.map(prPillLabel).join(", ")}`}
          accessibilityHint="Rings the bell. Long press to put it away"
          style={[styles.pr, { top: box.top, height: tray - box.top }]}
        >
          <Text style={styles.prKinds} numberOfLines={1} adjustsFontSizeToFit>
            {pr.kinds.map(prPillLabel).join(" + ")}
          </Text>
          <Text style={styles.prValue} numberOfLines={1} adjustsFontSizeToFit>
            {recordLabel(pr.kinds, prSet, app.weightUnit)}
          </Text>
        </Pressable>
      )}

      {resting && !prLive && rest && restNow && (
        <RestControls
          label={restNow.label}
          phase={restNow.phase}
          top={box.top}
          height={tray + 44 - box.top}
          load={load}
          glyph={equipmentGlyph(equipment)}
          onShift={(s) => {
            Haptic.tick();
            setSession({ rest: { ...rest, endsAt: rest.endsAt + s * 1000 } });
          }}
          onSkip={() => {
            Haptic.drop(0.3);
            setSession({ rest: null });
            setMode("front");
          }}
          onLoad={() => {
            Haptic.lift(heft(loader.grams));
            setMode("front");
          }}
        />
      )}

      {entry && (
        <ScrollView
          ref={strip}
          horizontal
          showsHorizontalScrollIndicator={false}
          style={[styles.tokens, { top: tokensTop }]}
          contentContainerStyle={styles.tokensIn}
        >
          {entry.sets.map((s, i) => {
            const h = hintFor(i, entry.lastTime) ?? carried(entry, i);
            const here = s.id === set?.id;
            const grams = here
              ? loader.grams
              : (s.weightG ?? h?.weightG ?? null);
            const reps = here ? loader.reps : (s.reps ?? h?.reps ?? null);
            const isDone = s.completedAt !== null;
            const isPr = isDone && s.prKinds.length > 0;
            const type = SET_TYPE_LABELS[s.type as KnownSetType] ?? "Set";
            return (
              <Pressable
                key={s.id}
                onLayout={place(s.id)}
                onPress={() => {
                  goTo(entry, s.id);
                  setMode("front");
                }}
                onLongPress={() => {
                  Haptic.click();
                  setSheet({ kind: "set", setId: s.id });
                }}
                accessibilityRole="button"
                accessibilityLabel={`Set ${labels[i]}, ${type}, ${bare(grams ?? 0, app.weightUnit)} ${app.weightUnit} × ${reps ?? 0}${isDone ? ", done" : ""}${isPr ? ", PR" : ""}`}
                accessibilityHint="Hold for its type or to delete it"
                accessibilityActions={[
                  { name: "longpress", label: "Set options" },
                ]}
                onAccessibilityAction={() =>
                  setSheet({ kind: "set", setId: s.id })
                }
                style={[
                  styles.token,
                  isDone && styles.tokenDone,
                  isPr && styles.tokenPr,
                  here && styles.tokenHere,
                ]}
              >
                <View
                  style={[
                    styles.stripe,
                    {
                      backgroundColor: grams
                        ? loadColor(grams, app.weightUnit)
                        : c.secondary,
                    },
                  ]}
                />
                <Text
                  style={[
                    styles.tokenText,
                    isDone && { color: isPr ? c.onBrass : c.onPrimary },
                    !isDone && !here && { color: c.muted },
                  ]}
                >
                  {s.type !== "normal" && `${labels[i]} `}
                  {grams === null && reps === null
                    ? "–"
                    : `${bare(grams ?? 0, app.weightUnit)}×${reps ?? 0}`}
                </Text>
              </Pressable>
            );
          })}
          <IconButton
            glyph="plus"
            label="Add set"
            onPress={() => {
              Haptic.plateOn(0.2);
              const id = app.newId();
              void write(
                (tx) => app.actions.addSet(tx, entry.id, id),
                // One more after a done set: that's the one you want next.
                () => done && setAt({ entryId: entry.id, setId: id }),
              );
            }}
          />
        </ScrollView>
      )}

      <View style={[styles.pad, { top: padTop }]}>
        {!entry ? (
          <Pad
            kind="steel"
            tall
            glyph="list"
            accessibilityLabel="Workout options"
            onPress={() => setSheet({ kind: "overview" })}
          />
        ) : allDone && done ? (
          <View style={styles.row}>
            <Pad
              tall
              glyph="up"
              accessibilityLabel={`Set ${labels[setAtIndex] ?? ""} not done`}
              onPress={() => void press()}
            />
            <Pad
              style={styles.flex}
              kind="iron"
              tall
              glyph="flag"
              hold
              label="Finish"
              accessibilityLabel="Finish workout"
              onPress={() => void finish()}
            />
          </View>
        ) : done ? (
          <Pad
            tall
            glyph="up"
            label={load}
            accessibilityLabel={`Set ${labels[setAtIndex] ?? ""} not done`}
            onPress={() => void press()}
          />
        ) : (
          <Pad
            kind="iron"
            tall
            onPress={() => void press()}
            accessibilityLabel={`Set ${labels[setAtIndex] ?? ""} done`}
          >
            {/* Down goes the bar: the pad is where a slam lands. */}
            <View style={styles.slam}>
              <Glyph name="down" size={18} color={c.onPrimary} weight={3} />
            </View>
            <Glyph name="check" size={34} color={c.onPrimary} weight={3.4} />
            {resting && <Text style={styles.padLoad}>{load}</Text>}
          </Pad>
        )}
      </View>

      <Overview
        visible={sheet?.kind === "overview"}
        onClose={() => setSheet(null)}
        view={view}
        unit={app.weightUnit}
        done={p.done}
        total={p.total}
        volumeG={liveVolume(view)}
        drafts={drafts}
        exerciseOf={(e) => ({
          name: nameOf(e),
          equipment: itemOf(e)?.equipment ?? null,
        })}
        onTitle={(title) => write((tx) => edits.meta(tx, view.id, { title }))}
        onNotes={(notes) => write((tx) => edits.meta(tx, view.id, { notes }))}
        onPick={(e) => {
          setSheet(null);
          goTo(e);
        }}
        onMove={(from, to) => {
          const ids = view.entries.map((e) => e.id);
          const [id] = ids.splice(from, 1);
          if (id) ids.splice(to, 0, id);
          void write((tx) => edits.reorder(tx, view.id, ids));
        }}
        onRemove={(e) => void removeEntry(e)}
        onAdd={add}
        onFinish={() => void finish()}
        onDiscard={() => void discard()}
      />

      <Sheet
        visible={sheetEntry !== undefined}
        onClose={() => setSheet(null)}
        title={nameOf(sheetEntry)}
      >
        {sheetEntry && (
          <>
            <RestPicker
              value={sheetEntry.restSeconds}
              onChange={(restSeconds) =>
                void write((tx) =>
                  edits.entryMeta(tx, sheetEntry.id, { restSeconds }),
                )
              }
            />
            <NotesInput
              value={sheetEntry.notes ?? ""}
              placeholder="Note"
              label={`${nameOf(sheetEntry)} note`}
              drafts={drafts}
              onCommit={(text) =>
                write(async (tx) => {
                  // Removed while its note was still being typed: nothing to save.
                  if (!(await tx.getEntry(sheetEntry.id))) return;
                  await edits.entryMeta(tx, sheetEntry.id, {
                    notes: cleanNotes(text),
                  });
                })
              }
            />
            <Choice
              glyph="trash"
              label="Remove"
              danger
              accessibilityLabel={`Remove ${nameOf(sheetEntry)}`}
              onPress={() => {
                setSheet(null);
                void removeEntry(sheetEntry);
              }}
            />
          </>
        )}
      </Sheet>

      <Sheet
        visible={sheetSet !== undefined}
        onClose={() => setSheet(null)}
        title={
          sheetSet && entry
            ? `Set ${labels[entry.sets.indexOf(sheetSet)] ?? ""}`
            : undefined
        }
      >
        {sheetSet && (
          <>
            {SET_TYPES.map((type: SetType & KnownSetType) => (
              <Choice
                key={type}
                label={SET_TYPE_LABELS[type]}
                selected={sheetSet.type === type}
                onPress={() => {
                  setSheet(null);
                  if (sheetSet.type === type) return;
                  Haptic.click();
                  void write((tx) => edits.setType(tx, sheetSet.id, type));
                }}
              />
            ))}
            <Choice
              glyph="trash"
              label="Delete"
              accessibilityLabel="Delete set"
              danger
              onPress={() => void deleteSet(sheetSet)}
            />
          </>
        )}
      </Sheet>
    </View>
  );
}

function liveVolume(view: WorkoutView): number {
  return view.entries
    .flatMap((e) => e.sets)
    .reduce(
      (sum, s) =>
        s.completedAt !== null && (s.weightG ?? 0) > 0 && (s.reps ?? 0) > 0
          ? sum + (s.weightG ?? 0) * (s.reps ?? 0)
          : sum,
      0,
    );
}

/** The number that made it a record: the set itself, or the estimated max when only that fell. */
function recordLabel(
  kinds: readonly PrKind[],
  set: SetRow,
  unit: "kg" | "lb",
): string {
  const { weightG, reps } = set;
  const heaviest = kinds.includes("weight");
  if (!heaviest && kinds.includes("oneRm") && weightG && reps && reps > 1)
    return oneRmLabel(epley1RM(weightG, reps), unit).replace(/^e1RM /, "");
  if (weightG) return `${formatWeight(weightG, unit)} × ${reps ?? 0}`;
  return `× ${reps ?? 0}`;
}

/** The countdown over the spinning plate. Drag across it to wind time on or off. */
function RestControls({
  label,
  phase,
  top,
  height,
  load,
  glyph,
  onShift,
  onSkip,
  onLoad,
}: {
  label: string;
  phase: RestPhase;
  top: number;
  height: number;
  load: string;
  glyph: GlyphName;
  onShift: (seconds: number) => void;
  onSkip: () => void;
  onLoad: () => void;
}) {
  const styles = useStyles();
  const wound = useRef(0);
  const shift = useRef(onShift);
  shift.current = onShift;
  const wind = usePan({
    axis: "x",
    onStart: () => {
      wound.current = 0;
    },
    onMove: ({ dx }) => {
      const at = Math.trunc(dx / 16);
      if (at === wound.current) return;
      shift.current((at - wound.current) * 5);
      wound.current = at;
    },
  });
  return (
    <View {...wind} style={[styles.rest, { top, height }]}>
      <View style={styles.countRow}>
        <Pressable
          onPress={() => onShift(-15)}
          accessibilityRole="button"
          accessibilityLabel="15 seconds less"
          style={styles.wind}
        >
          <Text style={styles.windText}>−15</Text>
        </Pressable>
        <Text
          style={[styles.count, phase !== "resting" && styles.ready]}
          numberOfLines={1}
          adjustsFontSizeToFit
          maxFontSizeMultiplier={1.1}
          accessibilityLabel={`${REST_NAMES[phase]} ${label}`}
        >
          {label}
        </Text>
        <Pressable
          onPress={() => onShift(15)}
          accessibilityRole="button"
          accessibilityLabel="15 seconds more"
          style={styles.wind}
        >
          <Text style={styles.windText}>+15</Text>
        </Pressable>
      </View>
      <View style={styles.flex} />
      <View style={styles.restFoot}>
        <Pad
          kind="steel"
          glyph={glyph}
          accessibilityLabel={`Load the next set, ${load}`}
          onPress={onLoad}
          style={styles.flex}
        />
        <Pad
          kind="steel"
          glyph="close"
          accessibilityLabel="Skip rest"
          onPress={onSkip}
        />
      </View>
    </View>
  );
}

const REST_STOPS: readonly (number | null)[] = [
  null,
  0,
  30,
  60,
  90,
  120,
  180,
  300,
];
const restText = (s: number | null) =>
  s === null
    ? "Auto"
    : s === 0
      ? "Off"
      : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;

/** In minutes, since the clock beside it says what it is. */
const restStop = (s: number | null) => {
  if (s === null || s === 0) return restText(s);
  const half = s % 60 === 30;
  if (s % 60 !== 0 && !half) return restText(s);
  return `${Math.floor(s / 60) || ""}${half ? "½" : ""}`;
};

/** How long to rest after each set, as stops on a rail. */
export function RestPicker({
  value,
  onChange,
}: {
  value: number | null;
  onChange: (seconds: number | null) => void;
}) {
  const stops = REST_STOPS.includes(value)
    ? REST_STOPS
    : [...REST_STOPS, value].sort((a, b) => (a ?? -1) - (b ?? -1));
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
      <Glyph name="clock" size={26} color={useColors().muted} />
      <View style={{ flex: 1 }}>
        <Detents
          label={`Rest. Auto is ${restText(DEFAULT_REST_SECONDS)}`}
          value={String(value)}
          options={stops.map((s) => ({
            value: String(s),
            label: restText(s),
            text: restStop(s),
          }))}
          onChange={(v) => onChange(v === "null" ? null : Number(v))}
        />
      </View>
    </View>
  );
}

const useStyles = themedStyles((c) => ({
  flex: { flex: 1 },
  row: { flexDirection: "row", gap: 10 },
  top: {
    position: "absolute",
    left: 6,
    right: 6,
    zIndex: 2,
    flexDirection: "row",
    alignItems: "center",
  },
  stations: { alignItems: "center", paddingHorizontal: 4 },
  station: {
    width: 42,
    height: 48,
    alignItems: "center",
    justifyContent: "center",
  },
  slam: { position: "absolute", top: 3, opacity: 0.6 },
  rail: {
    position: "absolute",
    bottom: 4,
    left: 0,
    right: 0,
    height: 2,
    backgroundColor: c.well,
  },
  under: {
    position: "absolute",
    bottom: 3,
    width: 22,
    height: 4,
    borderRadius: 2,
  },
  underOn: { backgroundColor: c.text },
  restTag: {
    height: 36,
    borderRadius: 8,
    paddingHorizontal: 10,
    justifyContent: "center",
    backgroundColor: c.well,
  },
  restTagText: { fontSize: 22, fontWeight: "800" },
  /** Rest is up: the digits flip over. */
  ready: {
    color: c.onPrimary,
    backgroundColor: c.primary,
    borderRadius: 8,
    overflow: "hidden",
  },
  head: {
    position: "absolute",
    left: 20,
    right: 6,
    zIndex: 2,
    flexDirection: "row",
    alignItems: "center",
  },
  name: { fontSize: 28, lineHeight: 34 },
  empty: {
    flex: 1,
    alignItems: "center",
    justifyContent: "flex-end",
    paddingBottom: 150,
  },
  emptyText: { fontSize: 34, fontWeight: "800" },
  tokens: { position: "absolute", left: 0, right: 0, height: 64 },
  tokensIn: { paddingHorizontal: 16, gap: 8, alignItems: "center" },
  token: {
    minWidth: 74,
    height: 48,
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingTop: 4,
    alignItems: "center",
    justifyContent: "center",
    overflow: "hidden",
    backgroundColor: c.well,
  },
  tokenDone: { backgroundColor: c.primary },
  tokenPr: { backgroundColor: c.pr },
  tokenHere: { height: 60, borderWidth: 3, borderColor: c.text },
  stripe: { position: "absolute", top: 0, left: 0, right: 0, height: 6 },
  tokenText: { fontSize: 21, fontWeight: "800" },
  pad: { position: "absolute", left: 14, right: 14 },
  padLoad: { fontSize: 30, fontWeight: "800", color: c.onPrimary },
  pr: {
    position: "absolute",
    left: 20,
    right: 20,
    alignItems: "center",
    justifyContent: "flex-end",
    paddingBottom: 12,
  },
  prKinds: { fontSize: 30, fontWeight: "800", color: c.brass },
  prValue: { fontSize: 84, lineHeight: 88, fontWeight: "800" },
  rest: { position: "absolute", left: 0, right: 0 },
  countRow: { flexDirection: "row", alignItems: "center" },
  count: {
    flex: 1,
    fontSize: 132,
    lineHeight: 136,
    fontWeight: "800",
    textAlign: "center",
  },
  wind: {
    width: 66,
    height: 90,
    alignItems: "center",
    justifyContent: "center",
  },
  windText: { fontSize: 26, color: c.muted },
  restFoot: { flexDirection: "row", gap: 10, paddingHorizontal: 14 },
}));
