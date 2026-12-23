import { useCallback, useMemo, useRef } from "react";
import { View } from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import { runOnJS } from "react-native-reanimated";
import Svg, { Rect } from "react-native-svg";
import { HUES } from "@/space/muscles";
import { usePinch } from "@/space/pinch";
import { Haptic } from "@/ui/haptic";
import { useColors } from "@/ui/theme";
import type { Session } from "@/workout/session";
import { blockHeight, ceilingFor } from "./block-size";

export const SKYLINE_HEIGHT = 54;

/**
 * The whole workout in one strip under your thumb, solid where it's done.
 * Slide along it to walk to any set.
 */
export function Skyline({
  session,
  width,
}: {
  session: Session;
  width: number;
}) {
  const c = useColors();
  const { flat, entries, current } = session;
  const gapCount = Math.max(0, entries.length - 1);
  const w = Math.min(30, (width - gapCount * 7) / Math.max(1, flat.length) - 2);
  const total = flat.length * (w + 2) + gapCount * 7;
  const xs: number[] = [];
  let x = (width - total) / 2;
  let last: string | null = null;
  for (const f of flat) {
    if (last !== null && last !== f.entry.id) x += 7;
    last = f.entry.id;
    xs.push(x);
    x += w + 2;
  }
  const ceilings = new Map(
    entries.map((e) => [
      e.id,
      ceilingFor(...e.sets.map((s) => s.plan.weightG)),
    ]),
  );

  const js = useRef({ to(_x: number) {} });
  js.current.to = (px) => {
    let best = 0;
    for (let i = 1; i < xs.length; i++)
      if (
        Math.abs((xs[i] ?? 0) + w / 2 - px) <
        Math.abs((xs[best] ?? 0) + w / 2 - px)
      )
        best = i;
    const f = flat[best];
    if (!f || best === current?.index) return;
    if (f.entry.id !== current?.entry.id) Haptic.click();
    else Haptic.tick();
    session.focus(f.set.id);
  };
  const to = useCallback((px: number) => js.current.to(px), []);
  const { pinch, pinching } = usePinch();
  const slide = useMemo(
    () =>
      Gesture.Race(
        Gesture.Pan()
          .simultaneousWithExternalGesture(pinch)
          .maxPointers(1)
          .minDistance(3)
          .onUpdate((e) => {
            if (!pinching.value) runOnJS(to)(e.x);
          }),
        Gesture.Tap().onEnd((e) => {
          runOnJS(to)(e.x);
        }),
      ),
    [to, pinch, pinching],
  );
  const step = (by: 1 | -1) => {
    const f = flat[(current?.index ?? 0) + by];
    if (f) session.focus(f.set.id);
    else Haptic.wall();
  };
  return (
    <GestureDetector gesture={slide}>
      <View
        collapsable={false}
        style={{ width, height: SKYLINE_HEIGHT }}
        accessible
        accessibilityRole="adjustable"
        accessibilityLabel="Sets"
        accessibilityValue={{
          text: `${current?.entry.name ?? ""}, set ${(current?.index ?? 0) + 1} of ${flat.length}. ${session.done} done`,
        }}
        accessibilityActions={[{ name: "increment" }, { name: "decrement" }]}
        onAccessibilityAction={(e) =>
          step(e.nativeEvent.actionName === "increment" ? 1 : -1)
        }
      >
        <Svg width={width} height={SKYLINE_HEIGHT}>
          {flat.map(({ set, entry }, i) => {
            const h = Math.round(
              blockHeight(
                set.plan.weightG ?? 0,
                ceilings.get(entry.id) ?? 1,
                10,
                38,
              ),
            );
            const here = i === current?.index;
            const hue = HUES[entry.group];
            const left = xs[i] ?? 0;
            return set.done ? (
              <Rect
                key={set.id}
                x={left}
                y={42 - h}
                width={w}
                height={h}
                fill={hue.front}
              />
            ) : (
              <Rect
                key={set.id}
                x={left + 1}
                y={43 - h}
                width={w - 2}
                height={h - 2}
                fill="none"
                stroke={here ? c.text : hue.side}
                strokeWidth={2}
              />
            );
          })}
          {current && (
            <Rect
              x={xs[current.index] ?? 0}
              y={46}
              width={w}
              height={5}
              fill={c.text}
            />
          )}
        </Svg>
      </View>
    </GestureDetector>
  );
}
