import { useIsFocused } from "expo-router";
import { useEffect, useLayoutEffect, useRef } from "react";
import {
  AccessibilityInfo,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from "react-native";
import { type NodeSpec, stage } from "./stage";

const NOTHING: readonly NodeSpec[] = [];

/**
 * Puts these objects on stage while the screen is in front. Runs after every
 * render, and the stage only moves what changed. Spread the result on a
 * ScrollView whose content the objects should travel with.
 */
export function useStage(nodes: readonly NodeSpec[] = NOTHING) {
  const focused = useIsFocused();
  const y = useRef(0);
  const front = useRef(focused);
  front.current = focused;
  useLayoutEffect(() => {
    if (!focused) return;
    stage.scroll(y.current);
    stage.set(nodes);
  }, [focused, nodes]);
  const onScroll = useRef((e: NativeSyntheticEvent<NativeScrollEvent>) => {
    y.current = e.nativeEvent.contentOffset.y;
    if (front.current) stage.scroll(y.current);
  }).current;
  return { onScroll, scrollEventThrottle: 16 };
}

/** For screens outside the navigator (onboarding), which are always in front. */
export function useLooseStage(nodes: readonly NodeSpec[] = NOTHING): void {
  useLayoutEffect(() => {
    stage.scroll(0);
    stage.set(nodes);
  }, [nodes]);
}

/**
 * For a part of a screen that brings its own objects: they go on after the
 * screen's, and leave with it.
 */
export function useStagePart(nodes: readonly NodeSpec[]): void {
  const focused = useIsFocused();
  // No deps: a screen that sets its own stage again must not win.
  useEffect(() => {
    if (focused) stage.set(nodes);
  });
  // A layout cleanup, so the objects the screen puts on next stay.
  useLayoutEffect(() => () => stage.clear(nodes), [nodes]);
}

/** An empty floor, for the part of a screen that swaps with a 3D one. */
export function BareFloor(): null {
  useStage();
  return null;
}

/** Keeps the stage's reduced-motion flag current. Mounted once, at the root. */
export function useStageMotion(): void {
  useEffect(() => {
    const set = (r: boolean) => {
      stage.reduced = r;
      stage.wake();
    };
    AccessibilityInfo.isReduceMotionEnabled().then(set, () => {});
    const sub = AccessibilityInfo.addEventListener("reduceMotionChanged", set);
    return () => sub.remove();
  }, []);
}
