// Whether the 3D area shows the weight or you. You take the weight's place
// while you rest, or when you ask for it. Nothing swaps under a finger.
import type { Uuid } from "@lite/core";
import { useCallback, useEffect, useRef, useState } from "react";
import { AccessibilityInfo, Platform } from "react-native";
import { useReduceMotion } from "@/ui/reduce-motion";

/** Long enough to see the bar land in its rack first. */
export const RACK_MS = 1400;
/** You see that the set counted before anything moves. */
const TICK_MS = 500;
/** This long without a touch, you're done loading. */
const LOADED_MS = 4000;
/** And done turning yourself around. */
const TURNED_MS = 800;

export interface StageView {
  /** You are in view, not the weight. */
  figure: boolean;
  /** You're resting from a set of this exercise, and the time isn't up. */
  resting: boolean;
  /** Shows the other one. */
  swap(): void;
  /** A finger went down on the 3D area, or came off it. */
  touch(down: boolean): void;
  /** The weight changed by hand. */
  moved(): void;
  /** Milliseconds since the last touch or change. 0 while a finger is down. */
  quietMs(): number;
}

/** True until `endsAt`, and not after. */
function useBefore(endsAt: number | null): boolean {
  const [, setPassed] = useState(0);
  const before = endsAt !== null && Date.now() < endsAt;
  useEffect(() => {
    if (endsAt === null || !before) return;
    const t = setTimeout(() => setPassed(endsAt), endsAt - Date.now() + 10);
    return () => clearTimeout(t);
  }, [endsAt, before]);
  return before;
}

/** With a screen reader on, controls that go away by themselves take the focus with them. */
function useScreenReader(): boolean {
  // A browser can't tell, and react-native-web always says yes. A phone counts
  // as yes until it answers.
  const [on, setOn] = useState(Platform.OS !== "web");
  useEffect(() => {
    if (Platform.OS === "web") return;
    AccessibilityInfo.isScreenReaderEnabled().then(setOn, () => setOn(false));
    const sub = AccessibilityInfo.addEventListener(
      "screenReaderChanged",
      setOn,
    );
    return () => sub.remove();
  }, []);
  return on;
}

export function useStageView({
  entryId,
  swaps,
  restSetId,
  endsAt,
  racks,
  busy,
}: {
  /** The exercise in the 3D area. */
  entryId: Uuid | null;
  /** There are two things to show. If not, it's always the weight. */
  swaps: boolean;
  /** The set of this exercise you're resting from. */
  restSetId: Uuid | null;
  /** When that rest is over. */
  endsAt: number | null;
  /** The bar goes back in a rack after a set. */
  racks: boolean;
  /** The number pad is open. */
  busy: boolean;
}): StageView {
  const still = useReduceMotion() !== false;
  const reader = useScreenReader();
  const running = useBefore(restSetId === null ? null : endsAt);
  // What you asked for holds until the rest starts or ends, or another exercise
  // comes. For a screen reader, a rest changes nothing.
  const rest = running && !reader ? restSetId : "";
  const moment = `${entryId} ${rest} ${swaps}`;
  const [asked, setAsked] = useState<{
    moment: string;
    figure: boolean;
  } | null>(null);
  // Gone for good, or it would come back after the rest.
  if (asked && asked.moment !== moment) setAsked(null);
  const want =
    swaps && (asked?.moment === moment ? asked.figure : running && !reader);
  const [shown, setShown] = useState({ entryId, figure: want });
  // Another exercise never waits, or the last one would stay in view.
  if (shown.entryId !== entryId) setShown({ entryId, figure: want });
  const figure = shown.entryId === entryId ? shown.figure : want;

  const hand = useRef({ down: false, atMs: 0 });
  const quietMs = useCallback(
    () => (hand.current.down ? 0 : Date.now() - hand.current.atMs),
    [],
  );
  useEffect(() => {
    if (want === figure || busy) return;
    const ready =
      Date.now() + (want ? (racks && !still ? RACK_MS : TICK_MS) : 0);
    const quiet = want ? LOADED_MS : TURNED_MS;
    let t: ReturnType<typeof setTimeout>;
    const look = () => {
      const left = Math.max(ready - Date.now(), quiet - quietMs());
      if (left > 0) t = setTimeout(look, left);
      else setShown({ entryId, figure: want });
    };
    look();
    return () => clearTimeout(t);
  }, [want, figure, busy, racks, still, entryId, quietMs]);

  return {
    figure,
    resting: running,
    quietMs,
    swap: () => {
      setAsked({ moment, figure: !figure });
      setShown({ entryId, figure: !figure });
    },
    touch: (down) => {
      hand.current = { down, atMs: Date.now() };
    },
    moved: () => {
      hand.current.atMs = Date.now();
    },
  };
}
