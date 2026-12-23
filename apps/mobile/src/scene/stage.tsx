import {
  gramsToUnit,
  platesPerSide,
  stepSizes,
  unitToGrams,
  type WeightUnit,
} from "@lite/core";
import {
  BlurStyle,
  Canvas,
  createPicture,
  Picture,
  Skia,
} from "@shopify/react-native-skia";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Pressable, View } from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import Animated, {
  runOnJS,
  useAnimatedReaction,
  useAnimatedStyle,
  useDerivedValue,
  useSharedValue,
  withSpring,
  withTiming,
} from "react-native-reanimated";
import { useAppStore } from "@/data/app-store";
import { prBannerTitle } from "@/history/logic";
import { Glyph } from "@/space/glyph";
import { Key } from "@/space/key";
import { BLOCK_INK, GROUPS } from "@/space/muscles";
import { usePinch } from "@/space/pinch";
import { LAND, SPRING, useStill } from "@/space/reduce-motion";
import { useBack } from "@/space/use-back";
import { Haptic } from "@/ui/haptic";
import {
  MAX_GRAMS,
  type PadState,
  padPress,
  stepHaptic,
} from "@/ui/stepper-logic";
import { Text, themedStyles, useColors } from "@/ui/theme";
import {
  REST_STEP_S,
  type RestTimer,
  restLeft,
  shiftRest,
  startRest,
  useRestClock,
} from "@/workout/rest";
import type { LiveEntry, LiveSet, Session } from "@/workout/session";
import {
  blockHeight,
  blockWidth,
  ceilingFor,
  DOUBLE_TAP_MS,
  fitType,
  isThrow,
  REPS_PX,
  THROW,
  UNDO_PX,
  WEIGHT_PX,
} from "./block-size";
import { drawBox, makeBrushes, quad, stroke } from "./draw";
import { SKYLINE_HEIGHT } from "./skyline";

/** How high a block hangs for a long rest. */
const HANG = 104;
const hangFor = (seconds: number) =>
  seconds <= 0 ? 0 : 16 + (HANG - 16) * Math.min(1, seconds / 180);

/** Height of the thumb row under the ground. */
export const STAGE_DOCK = 118;

/**
 * The set in your hands. Its block fills the screen: pull it taller for
 * weight, wider for reps, push the key up to throw it and log it, pull it down
 * to bring a logged one back. While you rest the next one hangs above the
 * ground and comes down as the time runs out; grab the gap to change how long.
 */
export const Stage = memo(function Stage({
  session,
  set,
  entry,
  rest,
  setRest,
  width,
  height,
  top,
  bestG,
  onMore,
  here,
}: {
  session: Session;
  set: LiveSet;
  entry: LiveEntry;
  rest: RestTimer | null;
  setRest: (t: RestTimer | null) => void;
  width: number;
  height: number;
  /** Where the block may start, under the header. */
  top: number;
  /** The heaviest this lift has ever been. The ceiling. */
  bestG: number | null;
  onMore: () => void;
  /** False once you've zoomed away from the set. */
  here: boolean;
}) {
  const styles = useStyles();
  const c = useColors();
  const app = useAppStore();
  const unit = app.weightUnit;
  const still = useStill();
  const floorY = height - STAGE_DOCK;
  const minW = 148;
  const maxW = width - 84;
  const minH = 176;
  const maxH = floorY - top - 26;
  const equipment = entry.exercise?.equipment ?? null;
  const barbell = equipment === "barbell";
  const { small } = stepSizes(equipment, unit);

  const saved = {
    grams: set.plan.weightG,
    reps: set.plan.reps,
  };
  // What the finger says right now. Null once it has let go and saved.
  const [draft, setDraft] = useState<{ grams?: number; reps?: number }>({});
  const [pad, setPad] = useState<"weight" | "reps" | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new set starts clean
  useEffect(() => {
    setDraft({});
    setPad(null);
  }, [set.id]);
  const grams = draft.grams ?? saved.grams ?? 0;
  const reps = draft.reps ?? saved.reps ?? 0;
  const known = {
    weight: draft.grams !== undefined || saved.grams !== null,
    reps: draft.reps !== undefined || saved.reps !== null,
  };
  // Fixed for the set, so the block grows under the finger instead of the scale shrinking.
  // biome-ignore lint/correctness/useExhaustiveDependencies: one scale per set
  const ceiling = useMemo(
    () => ceilingFor(bestG, set.hint?.weightG, saved.grams),
    [set.id, bestG],
  );

  const w = useSharedValue(blockWidth(reps, minW, maxW));
  const h = useSharedValue(blockHeight(grams, ceiling, minH, maxH));
  const hang = useSharedValue(hangFor(restLeft(rest, Date.now())));
  const swell = useSharedValue(1);
  // How far the log key has been pushed up, or pulled down to undo.
  const push = useSharedValue(0);
  const back = useSharedValue(0);
  // The one that just left your hands.
  const gone = useSharedValue(1);
  const ghost = useSharedValue({ w: 0, h: 0, hue: 0, hang: 0 });
  const hue = GROUPS.indexOf(entry.group);

  useEffect(() => {
    const spring = still ? { duration: 0 } : null;
    w.value = spring
      ? withTiming(blockWidth(reps, minW, maxW), spring)
      : withSpring(blockWidth(reps, minW, maxW), {
          stiffness: 700,
          damping: 34,
          mass: 0.7,
        });
    h.value = spring
      ? withTiming(blockHeight(grams, ceiling, minH, maxH), spring)
      : withSpring(blockHeight(grams, ceiling, minH, maxH), {
          stiffness: 700,
          damping: 34,
          mass: 0.7,
        });
  }, [grams, reps, ceiling, maxW, maxH, still, w, h]);

  // A new set comes down from above, or slides up if you walked to it.
  const lastSet = useRef(set.id);
  useEffect(() => {
    if (lastSet.current === set.id) return;
    lastSet.current = set.id;
    if (still) return;
    swell.value = 0.86;
    swell.value = withSpring(1, SPRING);
  }, [set.id, still, swell]);

  // The hang follows the clock once a second in one short move, then holds
  // still, so a two-minute rest doesn't animate for two minutes.
  const clock = useRestClock(rest);
  const dragging = useRef(false);
  const left = clock?.left ?? 0;
  useEffect(() => {
    if (dragging.current) return;
    const to = hangFor(left);
    hang.value =
      to === 0
        ? withSpring(0, LAND)
        : withTiming(to, { duration: still ? 0 : 260 });
  }, [left, hang, still]);

  const commit = useCallback(
    (d: { grams?: number; reps?: number }) => {
      if (d.grams !== undefined && d.grams !== saved.grams)
        session.setWeight(set, d.grams);
      if (d.reps !== undefined && d.reps !== saved.reps)
        session.setReps(set, d.reps);
      setDraft({});
    },
    [session, set, saved.grams, saved.reps],
  );

  // Zooming away with the pad open keeps what you typed.
  const draftRef = useRef(draft);
  draftRef.current = draft;
  useEffect(() => {
    if (here || pad === null) return;
    commit(draftRef.current);
    setPad(null);
  }, [here, pad, commit]);

  // The key stays put while the sets change under it, so the second half of a
  // double tap would land on the next set.
  const tossed = useRef(Number.NEGATIVE_INFINITY);
  const toss = useCallback(() => {
    const now = performance.now();
    if (now - tossed.current < DOUBLE_TAP_MS) return;
    tossed.current = now;
    if (set.done) return session.uncomplete(set.id);
    ghost.value = {
      w: w.value,
      h: h.value,
      hue,
      hang: hang.value + push.value * 1.5,
    };
    gone.value = 0;
    gone.value = withTiming(1, { duration: still ? 0 : 520 });
    session.complete(set.id);
  }, [session, set, ghost, gone, w, h, hang, push, hue, still]);

  // ---- The block under a finger. One finger, one axis at a time. ----
  const from = useRef({ grams: 0, reps: 0 });
  const at = useRef({ grams: 0, reps: 0 });
  const begin = () => {
    from.current = { grams, reps };
    at.current = { grams, reps };
    Haptic.lift();
  };
  const pull = (axis: "x" | "y", d: number) => {
    if (axis === "y") {
      const start = gramsToUnit(from.current.grams, unit);
      const steps = Math.trunc(-d / WEIGHT_PX);
      const next = Math.min(
        MAX_GRAMS,
        Math.max(0, unitToGrams(start + steps * small, unit)),
      );
      if (next === at.current.grams) return;
      const kind = stepHaptic(at.current.grams, next, {
        barbell,
        lastTimeGrams: set.hint?.weightG ?? null,
        unit,
      });
      if (next === 0) Haptic.wall();
      else Haptic[kind]();
      at.current.grams = next;
      setDraft({ grams: next });
    } else {
      const next = Math.min(
        1000,
        Math.max(0, from.current.reps + Math.trunc(d / REPS_PX)),
      );
      if (next === at.current.reps) return;
      if (next === 0) Haptic.wall();
      else if (next === set.hint?.reps) Haptic.confirm();
      else Haptic.tick();
      at.current.reps = next;
      setDraft({ reps: next });
    }
  };
  const release = (axis: "x" | "y" | "none") => {
    if (axis === "y") commit({ grams: at.current.grams });
    if (axis === "x") commit({ reps: at.current.reps });
    if (axis === "none") setDraft({});
  };
  // Gesture callbacks run on the UI thread and call back into this render's handlers.
  const js = useRef({ begin, pull, release });
  js.current = { begin, pull, release };
  const jsBegin = useCallback(() => js.current.begin(), []);
  const jsPull = useCallback(
    (axis: "x" | "y", d: number) => js.current.pull(axis, d),
    [],
  );
  const jsRelease = useCallback(
    (axis: "x" | "y" | "none") => js.current.release(axis),
    [],
  );

  const { pinch, pinching } = usePinch();
  const axis = useSharedValue<"x" | "y" | "none">("none");
  // Two fingers on two parts of the screen are a pinch, whatever each one is
  // on. A drag that turns into one lets go of the block.
  const spoiled = useSharedValue(false);
  const blocks = useMemo(() => {
    const drag = () =>
      Gesture.Pan()
        .maxPointers(1)
        .minDistance(8)
        .simultaneousWithExternalGesture(pinch)
        .onStart(() => {
          axis.value = "none";
          spoiled.value = false;
          runOnJS(jsBegin)();
        })
        .onUpdate((e) => {
          if (spoiled.value) return;
          if (pinching.value) {
            spoiled.value = true;
            runOnJS(jsRelease)("none");
            return;
          }
          if (axis.value === "none") {
            if (Math.hypot(e.translationX, e.translationY) < 12) return;
            axis.value =
              Math.abs(e.translationX) > Math.abs(e.translationY) ? "x" : "y";
          }
          runOnJS(jsPull)(
            axis.value,
            axis.value === "x" ? e.translationX : e.translationY,
          );
        })
        // A second finger or the system took over: leave the numbers alone.
        .onEnd((_, kept) => {
          runOnJS(jsRelease)(kept && !spoiled.value ? axis.value : "none");
        });
    // One each for the air around the block and the numbers on it.
    return { air: drag(), face: drag() };
  }, [axis, spoiled, pinch, pinching, jsBegin, jsPull, jsRelease]);

  // ---- The throw: push the key up and the block comes with it. ----
  const tossJs = useRef(toss);
  tossJs.current = toss;
  const jsToss = useCallback(() => tossJs.current(), []);
  const armed = useCallback(() => Haptic.charge(1), []);
  useAnimatedReaction(
    () => push.value > THROW.distance || back.value > UNDO_PX,
    (now, before) => {
      if (now && before === false) runOnJS(armed)();
    },
  );
  const isDone = set.done;
  const shove = useMemo(
    () =>
      Gesture.Pan()
        .maxPointers(1)
        .activeOffsetY([-8, 8])
        .simultaneousWithExternalGesture(pinch)
        .onStart(() => {
          spoiled.value = false;
        })
        .onUpdate((e) => {
          if (pinching.value) spoiled.value = true;
          if (spoiled.value) push.value = back.value = 0;
          else if (isDone) back.value = Math.max(0, e.translationY);
          else push.value = Math.max(0, -e.translationY);
        })
        .onEnd((e, done) => {
          // Taken over by the system or a second finger, it isn't a throw.
          if (!done || spoiled.value) return;
          if (isDone ? e.translationY > UNDO_PX : isThrow(e)) runOnJS(jsToss)();
        })
        .onFinalize(() => {
          push.value = withSpring(0, SPRING);
          back.value = withSpring(0, SPRING);
        }),
    [isDone, push, back, jsToss, pinch, pinching, spoiled],
  );
  const shoveStyle = useAnimatedStyle(() => ({
    transform: [
      {
        translateY:
          Math.min(26, back.value * 0.4) - Math.min(40, push.value * 0.45),
      },
    ],
  }));

  // ---- The gap: rest, by hand. ----
  const restFrom = useRef<{ timer: RestTimer; steps: number } | null>(null);
  const gapBegin = () => {
    dragging.current = true;
    restFrom.current = {
      timer:
        rest && restLeft(rest, Date.now()) > 0
          ? rest
          : startRest(Date.now(), 0),
      steps: 0,
    };
    Haptic.lift();
  };
  const gapPull = (d: number) => {
    const f = restFrom.current;
    if (!f) return;
    const steps = Math.trunc(-d / 20);
    if (steps === f.steps) return;
    const now = Date.now();
    const before = restLeft(rest, now);
    const next = shiftRest(f.timer, steps * REST_STEP_S, now);
    const after = restLeft(next, now);
    f.steps = steps;
    if (after === 0 && before === 0) return;
    if (after === 0) {
      Haptic.land();
      setRest(null);
    } else {
      // A whole minute is a bigger notch than fifteen seconds.
      Math.round(after / 60) !== Math.round(before / 60)
        ? Haptic.click()
        : Haptic.tick();
      setRest({
        ...next,
        readyMs: Math.max(f.timer.readyMs, after * 1000, 60_000),
      });
    }
    hang.value = withSpring(hangFor(after), SPRING);
  };
  const gapEnd = () => {
    dragging.current = false;
    restFrom.current = null;
  };
  // One notch without the drag.
  const notch = (by: 1 | -1) => {
    gapBegin();
    gapPull(-20 * by);
    gapEnd();
  };
  const gapJs = useRef({ gapBegin, gapPull, gapEnd });
  gapJs.current = { gapBegin, gapPull, gapEnd };
  const onGapBegin = useCallback(() => gapJs.current.gapBegin(), []);
  const onGapPull = useCallback((d: number) => gapJs.current.gapPull(d), []);
  const onGapEnd = useCallback(() => gapJs.current.gapEnd(), []);
  const gaps = useMemo(() => {
    const drag = () =>
      Gesture.Pan()
        .maxPointers(1)
        .minDistance(8)
        .simultaneousWithExternalGesture(pinch)
        .onStart(() => {
          runOnJS(onGapBegin)();
        })
        .onUpdate((e) => {
          if (!pinching.value) runOnJS(onGapPull)(e.translationY);
        })
        .onFinalize(() => {
          runOnJS(onGapEnd)();
        });
    return { air: drag(), clock: drag() };
  }, [pinch, pinching, onGapBegin, onGapPull, onGapEnd]);

  // ---- Drawing ----
  const brushes = useMemo(() => {
    const shadow = Skia.Paint();
    shadow.setColor(Skia.Color("#0A1A22"));
    shadow.setMaskFilter(Skia.MaskFilter.MakeBlur(BlurStyle.Normal, 9, true));
    const dashed = stroke(c.muted, 2.5);
    dashed.setPathEffect(Skia.PathEffect.MakeDash([9, 7], 0));
    const grip = stroke(BLOCK_INK, 3);
    return { ...makeBrushes(c), shadow, dashed, grip };
  }, [c]);
  const last = set.hint;
  const lastW = last?.reps != null ? blockWidth(last.reps, minW, maxW) : 0;
  const lastH =
    last?.weightG != null ? blockHeight(last.weightG, ceiling, minH, maxH) : 0;
  const bestY =
    bestG !== null && bestG > 0
      ? floorY - blockHeight(bestG, ceiling, minH, maxH)
      : null;
  const cx = width / 2 - 14;
  const done = set.done;
  const over = clock?.phase === "over";

  const picture = useDerivedValue(() => {
    const bw = w.value * swell.value;
    const bh = h.value * swell.value * (1 - hang.value / 700);
    const lift = hang.value + push.value * 1.5;
    const t = gone.value;
    const g = ghost.value;
    const eye = { x: width * 1.5, y: top - 150, k: 0.085 };
    return createPicture((canvas) => {
      const ground = Skia.PathBuilder.Make();
      ground.addRect(
        Skia.XYWHRect(0, floorY - 26, width, height - floorY + 26),
      );
      canvas.drawPath(ground.build(), brushes.floor);
      // Fifteen-second rungs up the gap, so it reads as time.
      if (lift > 14) {
        const rungs = Skia.PathBuilder.Make();
        for (let s = REST_STEP_S; s <= 180; s += REST_STEP_S) {
          const y = floorY - (16 + ((HANG - 16) * s) / 180);
          if (y < floorY - lift) break;
          const long = s % 60 === 0 ? 34 : 16;
          rungs.addRect(Skia.XYWHRect(cx - bw / 2 - 6 - long, y, long, 3));
        }
        canvas.drawPath(rungs.build(), brushes.muted);
      }

      // Its shadow: tight and dark on the ground, wide and faint while it hangs.
      const spread = 1 + lift / 260;
      brushes.shadow.setAlphaf(0.42 - Math.min(0.28, lift / 420));
      canvas.drawOval(
        Skia.XYWHRect(
          cx + 10 - (bw * spread) / 2,
          floorY - 8 - lift * 0.03,
          bw * spread,
          17,
        ),
        brushes.shadow,
      );

      // The best this lift has ever been. Push through it.
      if (bestY !== null) {
        const line = Skia.PathBuilder.Make();
        line.moveTo(0, bestY).lineTo(width, bestY);
        canvas.drawPath(line.build(), brushes.dashed);
      }

      const hueBrush = brushes.hues[hue];
      const x = cx - bw / 2;
      const y = floorY - lift - bh;
      if (hueBrush) {
        const lidY = y + (eye.y - y) * eye.k;
        const farX = x + bw + (eye.x - x - bw) * eye.k;
        // Sides first, so the face covers the seam.
        const side = Skia.PathBuilder.Make();
        const lid = Skia.PathBuilder.Make();
        const farL = x + (eye.x - x) * eye.k;
        quad(
          side,
          x + bw,
          y,
          farX,
          lidY,
          farX,
          y + bh + (eye.y - y - bh) * eye.k,
          x + bw,
          y + bh,
        );
        quad(lid, x, y, farL, lidY, farX, lidY, x + bw, y);
        canvas.drawPath(side.build(), hueBrush.side);
        canvas.drawPath(lid.build(), hueBrush.top);
        canvas.drawRect(Skia.XYWHRect(x, y, bw, bh), hueBrush.front);

        // One column a rep.
        const n = Math.round(reps);
        if (n > 1 && n <= 40) {
          const cols = Skia.PathBuilder.Make();
          for (let i = 1; i < n; i++)
            cols.addRect(Skia.XYWHRect(x + (bw * i) / n - 0.75, y, 1.5, bh));
          brushes.ink.setAlphaf(0.1);
          canvas.drawPath(cols.build(), brushes.ink);
          brushes.ink.setAlphaf(1);
        }

        // Grips: the two edges that move.
        const grips = Skia.PathBuilder.Make();
        const midX = (x + x + bw + farL + farX) / 4;
        const midY = (y + lidY) / 2;
        for (let i = -1; i <= 1; i++)
          grips
            .moveTo(midX - 20 + i * 1.5, midY + i * 6)
            .lineTo(midX + 20 + i * 1.5, midY + i * 6);
        const sx = (x + bw + farX) / 2;
        const sy = y + bh / 2 + (eye.y - y - bh / 2) * eye.k * 0.5;
        const gapX = Math.min(6, (farX - x - bw) / 4);
        for (let i = -1; i <= 1; i++)
          grips.moveTo(sx + i * gapX, sy - 20).lineTo(sx + i * gapX, sy + 20);
        brushes.grip.setAlphaf(0.55);
        canvas.drawPath(grips.build(), brushes.grip);

        if (done) {
          // Logged: it wears the same white cap line all the way round.
          brushes.cap.setAlphaf(1);
          canvas.drawRect(Skia.XYWHRect(x, y + bh - 10, bw, 10), brushes.cap);
        }
      }

      // Last time's block, as an outline you're trying to cover.
      if (lastW > 0 || lastH > 0) {
        const lw = lastW || bw;
        const lh = (lastH || bh) * (1 - lift / 700);
        const b = Skia.PathBuilder.Make();
        b.addRect(
          Skia.XYWHRect(
            cx - lw / 2 + 1.5,
            floorY - lift - lh + 1.5,
            lw - 3,
            lh - 3,
          ),
        );
        brushes.inkLine.setAlphaf(0.85);
        canvas.drawPath(b.build(), brushes.inkLine);
        brushes.inkLine.setAlphaf(1);
      }

      // The thrown one: up, away and small.
      const thrown = brushes.hues[g.hue];
      if (t < 1 && thrown) {
        const e = 1 - (1 - t) ** 2;
        const s = 1 - 0.72 * e;
        const gy = floorY - g.hang - g.h - e * (floorY + 60);
        canvas.save();
        canvas.translate(cx + Math.sin(e * 2.4) * 34, gy + (g.h * s) / 2);
        canvas.rotate(e * 26, 0, 0);
        drawBox(
          canvas,
          (-g.w * s) / 2,
          (-g.h * s) / 2,
          g.w * s,
          g.h * s,
          { x: width, y: -height, k: 0.05 },
          thrown,
        );
        canvas.restore();
      }
    });
  });

  const face = useAnimatedStyle(() => {
    const bh = h.value * swell.value * (1 - hang.value / 700);
    return {
      top: floorY - hang.value - push.value * 1.5 - bh,
      height: bh,
      width: w.value,
      left: cx - w.value / 2,
    };
  });
  const gapStyle = useAnimatedStyle(() => ({ height: 74 + hang.value }));

  const shownWeight = known.weight ? String(gramsToUnit(grams, unit)) : "–";
  const shownReps = known.reps ? String(reps) : "–";
  const targetW = blockWidth(reps, minW, maxW) - 26;
  const targetH = blockHeight(grams, ceiling, minH, maxH);
  const wSize = fitType(
    shownWeight,
    targetW - 34,
    Math.min(168, targetH * 0.52),
  );
  const rSize = fitType(shownReps, targetW * 0.5, Math.min(92, targetH * 0.34));
  const perSide = platesPerSide(gramsToUnit(grams, unit), unit);
  const nudge = (by: { weight?: number; reps?: number }) => {
    if (by.weight)
      commit({
        grams: Math.min(
          MAX_GRAMS,
          Math.max(0, unitToGrams(gramsToUnit(grams, unit) + by.weight, unit)),
        ),
      });
    if (by.reps) commit({ reps: Math.min(1000, Math.max(0, reps + by.reps)) });
    Haptic.tick();
  };
  const pr = session.pr;

  return (
    <View style={{ width, height }}>
      <Canvas
        style={{ position: "absolute", width, height }}
        pointerEvents="none"
      >
        <Picture picture={picture} />
      </Canvas>

      <GestureDetector gesture={blocks.air}>
        <View
          style={{
            position: "absolute",
            left: 0,
            right: 0,
            top: 0,
            height: floorY - 30,
          }}
          collapsable={false}
        />
      </GestureDetector>

      <Animated.View style={[styles.face, face]} pointerEvents="box-none">
        <GestureDetector gesture={blocks.face}>
          <View style={styles.numbers} collapsable={false}>
            <Pressable
              onPress={() => setPad("weight")}
              accessibilityRole="adjustable"
              accessibilityLabel="Weight"
              accessibilityValue={{
                text: `${shownWeight} ${unit === "kg" ? "kilograms" : "pounds"}${barbell && perSide > 0 ? `, ${perSide} per side` : ""}`,
              }}
              accessibilityHint="Opens the number pad"
              accessibilityActions={[
                { name: "increment" },
                { name: "decrement" },
              ]}
              onAccessibilityAction={(e) =>
                nudge({
                  weight:
                    e.nativeEvent.actionName === "increment" ? small : -small,
                })
              }
              style={styles.number}
            >
              <Text
                style={[
                  styles.big,
                  { fontSize: wSize, lineHeight: wSize * 0.92 },
                ]}
                maxFontSizeMultiplier={1}
              >
                {shownWeight}
              </Text>
              <Text style={styles.unit} maxFontSizeMultiplier={1}>
                {unit}
              </Text>
            </Pressable>
            {barbell && perSide > 0 && (
              <View style={styles.side}>
                <View style={styles.plate} />
                <Text style={styles.sideText} maxFontSizeMultiplier={1}>
                  {perSide}
                </Text>
                <View style={styles.plate} />
              </View>
            )}
            <Pressable
              onPress={() => setPad("reps")}
              accessibilityRole="adjustable"
              accessibilityLabel="Reps"
              accessibilityValue={{ text: shownReps }}
              accessibilityHint="Opens the number pad"
              accessibilityActions={[
                { name: "increment" },
                { name: "decrement" },
              ]}
              onAccessibilityAction={(e) =>
                nudge({
                  reps: e.nativeEvent.actionName === "increment" ? 1 : -1,
                })
              }
              style={styles.number}
            >
              <Text style={styles.times} maxFontSizeMultiplier={1}>
                ×
              </Text>
              <Text
                style={[
                  styles.big,
                  { fontSize: rSize, lineHeight: rSize * 0.98 },
                ]}
                maxFontSizeMultiplier={1}
              >
                {shownReps}
              </Text>
            </Pressable>
          </View>
        </GestureDetector>
      </Animated.View>

      {pr && (
        <Pressable
          onPress={session.clearPr}
          style={[
            styles.record,
            { top: Math.max(top - 8, (bestY ?? top) - 44) },
          ]}
          accessibilityRole="alert"
          accessibilityLiveRegion="assertive"
          accessibilityLabel={`${prBannerTitle(pr.kinds)}. Tap to dismiss`}
        >
          <View style={styles.recordCap} />
          <Text style={styles.recordText}>{prBannerTitle(pr.kinds)}</Text>
        </Pressable>
      )}

      {pad === null ? (
        <GestureDetector gesture={gaps.air}>
          <Animated.View
            style={[
              {
                position: "absolute",
                left: 0,
                right: 0,
                bottom: STAGE_DOCK - 74,
              },
              gapStyle,
            ]}
            collapsable={false}
          />
        </GestureDetector>
      ) : null}

      {pad === null ? (
        <View style={styles.dock} pointerEvents="box-none">
          <GestureDetector gesture={gaps.clock}>
            <View style={styles.rest} collapsable={false}>
              <Pressable
                onPress={() => {
                  if (clock) {
                    Haptic.land();
                    setRest(null);
                  } else {
                    Haptic.lift();
                    setRest(startRest(Date.now(), entry.restSeconds || 90));
                  }
                }}
                accessibilityRole="adjustable"
                accessibilityLabel={
                  clock
                    ? `Rest, ${clock.phase === "over" ? "over by" : ""} ${clock.label}. Tap to skip`
                    : "Start a rest"
                }
                accessibilityActions={[
                  { name: "increment", label: "15 seconds more" },
                  { name: "decrement", label: "15 seconds less" },
                ]}
                onAccessibilityAction={(e) => {
                  notch(e.nativeEvent.actionName === "increment" ? 1 : -1);
                }}
                style={styles.clockKey}
              >
                {clock ? (
                  <Text
                    style={[styles.clock, over && { color: c.error }]}
                    maxFontSizeMultiplier={1.1}
                    numberOfLines={1}
                    adjustsFontSizeToFit
                  >
                    {clock.label}
                  </Text>
                ) : (
                  <>
                    <Glyph name="clock" size={26} color={c.muted} />
                    <Grabber />
                  </>
                )}
              </Pressable>
              {clock && (
                <View>
                  {([1, -1] as const).map((by) => (
                    <Pressable
                      key={by}
                      onPress={() => notch(by)}
                      accessibilityRole="button"
                      accessibilityLabel={
                        by === 1 ? "15 seconds more" : "15 seconds less"
                      }
                      hitSlop={{ left: 4, right: 10 }}
                      style={styles.nudge}
                    >
                      <Glyph
                        name={by === 1 ? "up" : "down"}
                        size={24}
                        color={c.muted}
                        weight={3}
                      />
                    </Pressable>
                  ))}
                </View>
              )}
            </View>
          </GestureDetector>
          <GestureDetector gesture={shove}>
            <Animated.View
              style={[styles.throw, shoveStyle]}
              collapsable={false}
            >
              {!done && (
                <Glyph name="toss" size={24} color={c.text} weight={3} />
              )}
              <Key
                glyph={done ? "drop" : "check"}
                tone={done ? "plain" : "ink"}
                size={72}
                onPress={toss}
                a11y={done ? `Undo set ${set.label}` : `Log set ${set.label}`}
                style={{ width: 112 }}
              />
            </Animated.View>
          </GestureDetector>
          <View style={styles.right}>
            <Key
              glyph="more"
              onPress={onMore}
              size={52}
              a11y="Set, rest and exercise options"
            />
          </View>
        </View>
      ) : (
        <Pad
          key={`${set.id}${pad}`}
          field={pad}
          unit={unit}
          step={pad === "weight" ? small : 1}
          initial={pad === "weight" ? gramsToUnit(grams, unit) : reps}
          onChange={(v) =>
            setDraft(
              pad === "weight" ? { grams: unitToGrams(v, unit) } : { reps: v },
            )
          }
          onDone={(v) => {
            commit(
              v === null
                ? {}
                : pad === "weight"
                  ? { grams: unitToGrams(v, unit) }
                  : { reps: v },
            );
            setPad(null);
          }}
        />
      )}
    </View>
  );
});

function Grabber() {
  const c = useColors();
  return (
    <View style={{ gap: 4 }}>
      {[0, 1, 2].map((i) => (
        <View
          key={i}
          style={{
            width: 16,
            height: 3,
            backgroundColor: c.muted,
            opacity: 0.7,
          }}
        />
      ))}
    </View>
  );
}

const KEYS = ["1", "2", "3", "4", "5", "6", "7", "8", "9", ".", "0", "⌫"];

/** Exact numbers. The block above resizes as you type. */
function Pad({
  field,
  unit,
  step,
  initial,
  onChange,
  onDone,
}: {
  field: "weight" | "reps";
  unit: WeightUnit;
  step: number;
  initial: number;
  onChange: (value: number) => void;
  /** Null closes without a change. */
  onDone: (value: number | null) => void;
}) {
  const styles = useStyles();
  const [state, setState] = useState<PadState>({
    draft: String(initial),
    fresh: true,
  });
  const max = field === "weight" ? gramsToUnit(MAX_GRAMS, unit) : 1000;
  const parse = (d: string) => {
    const v = Number(d);
    return d !== "" && d !== "." && Number.isFinite(v) && v <= max ? v : null;
  };
  const show = (next: PadState) => {
    if (next.draft !== "" && next.draft !== "." && parse(next.draft) === null)
      return Haptic.wall();
    Haptic.tick();
    setState(next);
    onChange(parse(next.draft) ?? 0);
  };
  const by = (d: number) => {
    const v = Math.min(max, Math.max(0, (parse(state.draft) ?? 0) + d));
    show({ draft: String(Math.round(v * 100) / 100), fresh: true });
  };
  const value = parse(state.draft);
  const done = () => onDone(state.fresh && value === initial ? null : value);
  // Back closes the pad and keeps the number, as it does with a keyboard.
  const doneRef = useRef(done);
  doneRef.current = done;
  useBack(
    useCallback(() => {
      doneRef.current();
      return true;
    }, []),
  );
  return (
    <View style={styles.pad}>
      <View style={styles.keys}>
        {KEYS.map((k) => (
          <Pressable
            key={k}
            disabled={k === "." && field === "reps"}
            onPress={() => show(padPress(state, k))}
            accessibilityRole="button"
            accessibilityLabel={k === "⌫" ? "Delete" : k}
            style={({ pressed }) => [styles.key, pressed && styles.keyDown]}
          >
            <Text style={styles.keyText} maxFontSizeMultiplier={1}>
              {k === "." && field === "reps" ? "" : k}
            </Text>
          </Pressable>
        ))}
      </View>
      <View style={styles.padSide}>
        <View style={{ flexDirection: "row", gap: 6 }}>
          <Key
            wide
            size={48}
            glyph="minus"
            onPress={() => by(-step)}
            a11y={`${step} less`}
          />
          <Key
            wide
            size={48}
            glyph="plus"
            onPress={() => by(step)}
            a11y={`${step} more`}
          />
        </View>
        <Key
          glyph="check"
          tone="ink"
          size={104}
          disabled={value === null}
          onPress={done}
          a11y="Done"
        />
      </View>
    </View>
  );
}

const useStyles = themedStyles((c) => ({
  face: {
    position: "absolute",
    alignItems: "center",
    justifyContent: "center",
  },
  numbers: { alignItems: "center", justifyContent: "center", gap: 2 },
  number: {
    flexDirection: "row",
    alignItems: "baseline",
    justifyContent: "center",
    minHeight: 48,
  },
  big: {
    fontWeight: "800",
    color: BLOCK_INK,
    fontVariant: ["tabular-nums"],
    includeFontPadding: false,
  },
  unit: { fontSize: 22, fontWeight: "600", color: BLOCK_INK, marginLeft: 4 },
  times: { fontSize: 34, fontWeight: "600", color: BLOCK_INK, marginRight: 6 },
  side: { flexDirection: "row", alignItems: "center", gap: 6 },
  plate: { width: 5, height: 18, backgroundColor: BLOCK_INK, opacity: 0.7 },
  sideText: { fontSize: 20, fontWeight: "600", color: BLOCK_INK },
  record: {
    position: "absolute",
    alignSelf: "center",
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    backgroundColor: c.primary,
    paddingHorizontal: 16,
    height: 40,
  },
  recordCap: {
    width: 22,
    height: 7,
    backgroundColor: "#FFFFFF",
    borderWidth: 1,
    borderColor: c.muted,
  },
  recordText: { color: c.onPrimary, fontSize: 21, fontWeight: "800" },
  dock: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    height: STAGE_DOCK - 8,
    flexDirection: "row",
    alignItems: "flex-end",
    paddingHorizontal: 16,
    paddingBottom: 4,
  },
  rest: {
    flex: 1,
    height: 72,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  clockKey: {
    height: 72,
    flexShrink: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  nudge: {
    width: 36,
    height: 36,
    alignItems: "center",
    justifyContent: "center",
  },
  clock: {
    fontSize: 40,
    lineHeight: 44,
    fontWeight: "800",
    fontVariant: ["tabular-nums"],
  },
  throw: { alignItems: "center", gap: 4 },
  right: {
    flex: 1,
    height: 72,
    alignItems: "flex-end",
    justifyContent: "center",
  },
  pad: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: -SKYLINE_HEIGHT,
    height: STAGE_DOCK + SKYLINE_HEIGHT + 26,
    backgroundColor: c.floor,
    flexDirection: "row",
    gap: 12,
    paddingHorizontal: 16,
    paddingTop: 10,
    zIndex: 5,
  },
  keys: { flex: 1, flexDirection: "row", flexWrap: "wrap" },
  key: {
    width: "33.33%",
    height: 46,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 7,
  },
  keyDown: { backgroundColor: c.secondary },
  keyText: { fontSize: 32, lineHeight: 38, fontWeight: "600" },
  padSide: { width: 92, gap: 6 },
}));
