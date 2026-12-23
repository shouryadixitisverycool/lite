import type { ExerciseProgressRange } from "@lite/core";
import { DEFAULT_REST_SECONDS, type SetType } from "@lite/core";
import { useRouter } from "expo-router";
import { useCallback, useEffect, useState } from "react";
import { Pressable, View } from "react-native";
import Animated, {
  type SharedValue,
  useSharedValue,
} from "react-native-reanimated";
import { useAppStore } from "@/data/app-store";
import { countLabel } from "@/friends/stats";
import {
  REST_OPTIONS,
  restLabel,
  SET_TYPE_LABELS,
  SET_TYPES,
} from "@/history/logic";
import { confirmAction } from "@/settings/confirm";
import { Hold } from "@/space/hold";
import { Key } from "@/space/key";
import { type Choice, Menu } from "@/space/menu";
import { type Joint, useNest } from "@/space/nest";
import { setOrigin } from "@/space/origin";
import { Unread } from "@/space/page";
import { Haptic } from "@/ui/haptic";
import { Text, themedStyles } from "@/ui/theme";
import type { RestTimer } from "@/workout/rest";
import type { LiveEntry, Session } from "@/workout/session";
import { SessionView } from "@/workout/session-view";
import { blockHeight, blockWidth, ceilingFor } from "./block-size";
import { frontBlock, Lift } from "./lift";
import { useLift } from "./lift-data";
import { SKYLINE_HEIGHT, Skyline } from "./skyline";
import { STAGE_DOCK, Stage } from "./stage";
import { LEVEL } from "./view-model";

const TYPE_MARK: Record<string, string> = {
  normal: "1",
  warmup: "W",
  drop: "D",
  failure: "F",
};

type Sheet =
  | { kind: "set" }
  | { kind: "entry"; entry: LiveEntry }
  | { kind: "rest"; entry: LiveEntry }
  | null;

/** The three close zooms of the open workout: the set, its lift, the session. */
export function ActiveLayers({
  session,
  rest,
  setRest,
  level,
  zone,
  seam,
  width,
  height,
  sceneH,
  insetTop,
  goTo,
}: {
  session: Session;
  rest: RestTimer | null;
  setRest: (t: RestTimer | null) => void;
  level: SharedValue<number>;
  /** The nearest level, for what takes touches. */
  zone: number;
  seam: SharedValue<Joint>;
  width: number;
  height: number;
  sceneH: number;
  insetTop: number;
  goTo: (level: number) => void;
}) {
  const styles = useStyles();
  const app = useAppStore();
  const router = useRouter();
  const { current } = session;
  const [sheet, setSheet] = useState<Sheet>(null);
  const [note, setNote] = useState<{ entryId: string | null; n: number }>({
    entryId: null,
    n: 0,
  });
  const [range, setRange] = useState<ExerciseProgressRange>("1y");
  const exerciseId = current?.entry.exerciseId ?? "";
  const lift = useLift(exerciseId, range);
  const bestG = lift.data?.progress.summary.bestWeightG ?? null;

  const stageH = sceneH - SKYLINE_HEIGHT;
  const stageTop = insetTop + 116;
  const liftTop = insetTop + 96;
  const liftH = sceneH - liftTop - 8;

  // Where the same block stands in the set view and the lift view.
  const setLift = useSharedValue<Joint>(FLAT(width, height));
  const liftSession = useSharedValue<Joint>(FLAT(width, height));
  const [rowAt, setRowAt] = useState({ y: height * 0.3, h: 160 });
  // biome-ignore lint/correctness/useExhaustiveDependencies: `current` is new every render; its numbers are what matters
  useEffect(() => {
    if (!current) return;
    const { set, entry } = current;
    const sets = entry.sets.map((s) => ({
      weightG: s.plan.weightG,
      reps: s.plan.reps,
    }));
    const i = entry.sets.findIndex((s) => s.id === set.id);
    const floor = stageH - STAGE_DOCK;
    const w = blockWidth(sets[i]?.reps ?? 0, 148, width - 84);
    const h = blockHeight(
      sets[i]?.weightG ?? 0,
      ceilingFor(bestG, sets[i]?.weightG),
      176,
      floor - stageTop - 26,
    );
    const past = lift.data?.sessions.flatMap((s) => s.sets) ?? [];
    const far = frontBlock(
      sets,
      i,
      ceilingFor(...past.map((s) => s.weightG), ...sets.map((s) => s.weightG)),
      width,
      liftH - 116,
      (liftH - 116 - 92) * 0.8,
    );
    setLift.value = {
      near: { x: width / 2 - 14 - w / 2, y: floor - h, w, h },
      far: { ...far, y: far.y + liftTop },
    };
    const y = liftTop + liftH - 116 - 90;
    liftSession.value = {
      near: { x: 20, y, w: width - 40, h: 90 },
      far: {
        x: 16,
        y: rowAt.y + 46,
        w: Math.min(width - 60, sets.length * 62),
        h: 90,
      },
    };
  }, [
    current?.set.id,
    current?.set.weightG,
    current?.set.reps,
    current?.entry.sets.length,
    bestG,
    rowAt,
    width,
    stageH,
    liftH,
    lift.data,
  ]);

  const stageStyle = useNest(level, LEVEL.set, width, height, setLift, null);
  const liftStyle = useNest(
    level,
    LEVEL.lift,
    width,
    height,
    liftSession,
    setLift,
  );
  const sessionStyle = useNest(
    level,
    LEVEL.session,
    width,
    height,
    seam,
    liftSession,
  );

  const add = useCallback(() => {
    setOrigin({ x: width / 2 - 60, y: height * 0.6, w: 120, h: 60 });
    router.push({
      pathname: "/exercises",
      params: { workoutId: session.view.id },
    });
  }, [router, session.view.id, width, height]);

  const removeEntry = (entry: LiveEntry) => {
    const done = entry.sets.filter((s) => s.done).length;
    if (done === 0) return session.removeEntry(entry);
    void confirmAction({
      title: `Remove ${entry.name}?`,
      message: `Deletes ${countLabel(done, "logged set")}.`,
      confirm: "Remove",
      destructive: true,
    }).then((ok) => ok && session.removeEntry(entry));
  };

  const entryRows = (entry: LiveEntry): Choice[][] => {
    const i = session.entries.findIndex((e) => e.id === entry.id);
    return [
      [
        {
          glyph: "clock",
          label: restLabel(entry.restSeconds, DEFAULT_REST_SECONDS).replace(
            "Default ",
            "",
          ),
          a11y: "Rest length",
          onPress: () => setSheet({ kind: "rest", entry }),
        },
        {
          glyph: "note",
          label: "Note",
          onPress: () => {
            goTo(LEVEL.session);
            setNote((v) => ({ entryId: entry.id, n: v.n + 1 }));
          },
        },
        {
          glyph: "up",
          label: "Up",
          a11y: `Move ${entry.name} up`,
          disabled: i <= 0,
          onPress: () => session.move(entry.id, -1),
        },
        {
          glyph: "down",
          label: "Down",
          a11y: `Move ${entry.name} down`,
          disabled: i >= session.entries.length - 1,
          onPress: () => session.move(entry.id, 1),
        },
      ],
      [
        {
          glyph: "plus",
          label: "Set",
          a11y: `Add set to ${entry.name}`,
          onPress: () => session.addSet(entry.id),
        },
        {
          glyph: "plus",
          key: "exercise",
          label: "Exercise",
          a11y: "Add exercise",
          onPress: add,
        },
        {
          glyph: "note",
          key: "workout-note",
          label: "Workout",
          a11y: "Workout note",
          onPress: () => {
            goTo(LEVEL.session);
            setNote((v) => ({ entryId: null, n: v.n + 1 }));
          },
        },
        {
          glyph: "trash",
          label: "Exercise",
          a11y: `Remove ${entry.name}`,
          danger: true,
          onPress: () => removeEntry(entry),
        },
      ],
    ];
  };

  const rows: Choice[][] = (() => {
    if (!sheet) return [];
    if (sheet.kind === "rest")
      return [
        REST_OPTIONS.map((s) => ({
          key: String(s),
          mark:
            s === null
              ? restLabel(DEFAULT_REST_SECONDS)
              : s === 0
                ? "Off"
                : restLabel(s),
          label: s === null ? "Default" : "",
          a11y: `Rest ${restLabel(s, DEFAULT_REST_SECONDS)}`,
          selected: sheet.entry.restSeconds === s,
          onPress: () => session.setRestLength(sheet.entry.id, s),
        })),
      ];
    if (sheet.kind === "entry") return entryRows(sheet.entry);
    if (!current) return [];
    return [
      SET_TYPES.map((t) => ({
        key: `type-${t}`,
        mark: TYPE_MARK[t] ?? "",
        label: SET_TYPE_LABELS[t],
        selected: current.set.type === t,
        onPress: () => {
          if (current.set.type !== t)
            session.setType(current.set.id, t as SetType);
        },
      })),
      ...entryRows(current.entry),
    ];
  })();

  const here = current
    ? current.entry.sets.findIndex((s) => s.id === current.set.id)
    : 0;
  const allDone = session.total > 0 && session.done === session.total;

  return (
    <>
      <Animated.View
        style={[styles.fill, sessionStyle]}
        pointerEvents={zone === LEVEL.session ? "auto" : "none"}
      >
        <SessionView
          session={session}
          top={insetTop + 12}
          bottom={height - sceneH + 24}
          noteFor={note}
          onSet={(id) => {
            session.focus(id);
            goTo(LEVEL.set);
          }}
          onLift={(entry) => {
            const s = entry.sets.find((x) => !x.done) ?? entry.sets[0];
            if (s) session.focus(s.id);
            goTo(LEVEL.lift);
          }}
          onEntryMenu={(entry) => setSheet({ kind: "entry", entry })}
          onAdd={add}
          rowRef={(y, h) =>
            setRowAt((r) => (Math.abs(r.y - y) < 2 ? r : { y, h }))
          }
        />
      </Animated.View>

      {current && (
        <Animated.View
          style={[styles.fill, liftStyle]}
          pointerEvents={zone === LEVEL.lift ? "box-none" : "none"}
        >
          <Pressable
            style={[styles.head, { top: insetTop + 8 }]}
            onPress={() => {
              setOrigin({ x: 16, y: insetTop + 8, w: width - 32, h: 80 });
              router.push({
                pathname: "/exercises/[id]",
                params: { id: current.entry.exerciseId },
              });
            }}
            accessibilityRole="button"
            accessibilityLabel={`${current.entry.name}, details`}
          >
            <Text style={styles.name} numberOfLines={2}>
              {current.entry.name}
            </Text>
          </Pressable>
          <View style={{ position: "absolute", top: liftTop }}>
            {lift.failure && (
              <Unread
                failure={lift.failure}
                onRetry={() => void lift.refresh()}
              />
            )}
            {(lift.data || !lift.failure) && (
              <Lift
                data={lift.data}
                group={current.entry.group}
                front={current.entry.sets.map((s) => ({
                  weightG: s.plan.weightG,
                  reps: s.plan.reps,
                  done: s.done,
                }))}
                unit={app.weightUnit}
                nowMs={lift.nowMs}
                width={width}
                height={liftH}
                range={range}
                onRange={setRange}
                onOpenSession={(id) =>
                  router.push({ pathname: "/history/[id]", params: { id } })
                }
              />
            )}
          </View>
        </Animated.View>
      )}

      <Animated.View
        style={[styles.fill, stageStyle]}
        pointerEvents={zone === LEVEL.set ? "box-none" : "none"}
      >
        {current ? (
          <>
            {/* Under the stage, so the number pad comes up over it. */}
            <View style={{ position: "absolute", left: 16, top: stageH }}>
              <Skyline session={session} width={width - 32} />
            </View>
            <Stage
              session={session}
              set={current.set}
              entry={current.entry}
              rest={rest}
              setRest={setRest}
              width={width}
              height={stageH}
              top={stageTop}
              bestG={bestG}
              onMore={() => {
                Haptic.lift();
                setSheet({ kind: "set" });
              }}
              here={zone === LEVEL.set}
            />
            <View
              style={[styles.head, { top: insetTop + 8 }]}
              pointerEvents="box-none"
            >
              <Pressable
                onPress={() => goTo(LEVEL.lift)}
                accessibilityRole="button"
                accessibilityLabel={`${current.entry.name}, set ${here + 1} of ${current.entry.sets.length}`}
                accessibilityHint="Shows this lift over time"
              >
                <Text style={styles.name} numberOfLines={2}>
                  {current.entry.name}
                </Text>
              </Pressable>
              <View style={styles.under}>
                <View
                  style={styles.pips}
                  accessibilityElementsHidden
                  importantForAccessibility="no-hide-descendants"
                >
                  {current.entry.sets.map((s, i) => (
                    <View
                      key={s.id}
                      style={[
                        styles.pip,
                        s.done && styles.pipDone,
                        i === here && styles.pipHere,
                      ]}
                    />
                  ))}
                </View>
                {current.set.type !== "normal" && (
                  <Text style={styles.kind}>
                    {SET_TYPE_LABELS[
                      current.set.type as keyof typeof SET_TYPE_LABELS
                    ] ?? "Set"}
                  </Text>
                )}
                {current.entry.notes ? (
                  <Text style={styles.last} numberOfLines={1}>
                    {current.entry.notes}
                  </Text>
                ) : current.entry.lastTime.length > 0 ? null : (
                  <Text style={styles.last}>First time</Text>
                )}
              </View>
            </View>
            {allDone && (
              <View
                style={[styles.finish, { top: stageH - STAGE_DOCK - 78 }]}
                pointerEvents="box-none"
              >
                <Key glyph="plus" size={60} onPress={add} a11y="Add exercise" />
                <Key
                  tone="ink"
                  glyph="check"
                  label="Finish"
                  size={60}
                  wide
                  onPress={session.finish}
                  a11y="Finish workout"
                />
              </View>
            )}
          </>
        ) : (
          <View style={styles.empty}>
            <Key
              tone="ink"
              glyph="plus"
              label="Exercise"
              size={120}
              style={{ width: 220 }}
              onPress={add}
              a11y="Add exercise"
            />
          </View>
        )}
      </Animated.View>

      <Menu
        open={sheet !== null}
        title={
          sheet?.kind === "set"
            ? `Set ${current?.set.label ?? ""}`
            : (sheet?.entry.name ?? "")
        }
        rows={rows}
        onClose={() => setSheet(null)}
      >
        {sheet?.kind === "set" && current ? (
          <Hold
            glyph="trash"
            label="Delete set"
            onDone={() => {
              setSheet(null);
              session.deleteSet(current.set);
            }}
            ask={{
              title: "Delete this set?",
              message: current.set.done ? "It's logged. No undo." : "",
              confirm: "Delete",
            }}
          />
        ) : null}
      </Menu>
    </>
  );
}

const FLAT = (width: number, height: number): Joint => ({
  near: { x: 0, y: 0, w: width, h: height },
  far: { x: width / 4, y: height / 4, w: width / 2, h: height / 2 },
});

const useStyles = themedStyles((c) => ({
  fill: { position: "absolute", top: 0, left: 0, right: 0, bottom: 0 },
  head: { position: "absolute", left: 20, right: 20 },
  name: { fontSize: 30, lineHeight: 31, fontWeight: "800" },
  under: { flexDirection: "row", alignItems: "center", gap: 14, minHeight: 26 },
  pips: { flexDirection: "row", gap: 5 },
  pip: { width: 15, height: 9, borderWidth: 2, borderColor: c.muted },
  pipDone: { backgroundColor: c.muted },
  pipHere: { borderColor: c.text, height: 15, backgroundColor: c.text },
  kind: { fontSize: 18, fontWeight: "800" },
  last: { fontSize: 18, fontWeight: "600", color: c.muted, flexShrink: 1 },
  finish: {
    position: "absolute",
    left: 16,
    right: 16,
    flexDirection: "row",
    gap: 10,
  },
  empty: { flex: 1, alignItems: "center", justifyContent: "center" },
}));
