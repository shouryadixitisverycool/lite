// Whether the 3D area shows the weight or you, or is closed. It closes while you
// rest, so the list gets its room, and the deck under it shrinks to one row.
// Nothing opens or closes under a finger.
import type { RestTimer, Uuid } from "@lite/core";
import { useCallback, useEffect, useRef, useState } from "react";
import { AccessibilityInfo, Platform } from "react-native";
import { useReduceMotion } from "@/ui/reduce-motion";

/** Long enough to see the bar land in its rack first. */
export const RACK_MS = 1400;
/** You see that the set counted before anything moves. */
const TICK_MS = 500;
/** This long without a touch, you're done loading. */
const LOADED_MS = 4000;
/** This long without a touch on the screen, nothing is under a finger. */
const TURNED_MS = 800;

type Show = "weight" | "figure" | "closed";

export interface StageView {
  /** `closed` while you rest: no 3D, and the deck is one row. */
  show: Show;
  /** You're resting, so the deck can be closed. */
  canClose: boolean;
  /** You're resting from a set of this exercise, and the time isn't up. */
  resting: boolean;
  /** Opens a closed deck. An open one closes while you rest, or else shows the other one. */
  swap(): void;
  /** A finger went down on the 3D area or the rep counts, or came off them. */
  touch(down: boolean): void;
  /** The weight changed by hand. */
  moved(): void;
  /** The same as `touch`, for a finger anywhere on the screen. */
  touchScreen(down: boolean): void;
  /** Milliseconds since the last touch or change. 0 while a finger is down. */
  quietMs(): number;
}

const quietFor = (hand: { down: boolean; atMs: number }) =>
  hand.down ? 0 : Date.now() - hand.atMs;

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
  closes,
  rest,
  restingHere,
  busy,
}: {
  /** The exercise in the 3D area. */
  entryId: Uuid | null;
  /** There's a weight and you to show. If not, there is only one of them. */
  swaps: boolean;
  /** There's a set to rest for, with a 3D area or a stepper to put away. */
  closes: boolean;
  /** The rest on the strip below, whichever set it's from. */
  rest: RestTimer | null;
  /** It's from a set of this exercise. */
  restingHere: boolean;
  /** The number pad is open. */
  busy: boolean;
}): StageView {
  const still = useReduceMotion() !== false;
  const reader = useScreenReader();
  const running = useBefore(rest?.endsAt ?? null);
  const canClose = closes && running;
  // What you asked for holds until a rest starts or ends. Outside a rest,
  // another exercise ends it too. For a screen reader, a rest changes nothing.
  const moment =
    canClose && !reader ? `rest ${rest?.startedAt}` : `${entryId} ${swaps}`;
  const [asked, setAsked] = useState<{ moment: string; show: Show } | null>(
    null,
  );
  // Gone for good, or it would come back after the rest.
  if (
    asked &&
    (asked.moment !== moment || (asked.show === "closed" && !canClose))
  )
    setAsked(null);
  let want: Show = canClose && !reader ? "closed" : "weight";
  if (asked?.moment === moment) want = asked.show;
  if ((want === "figure" && !swaps) || (want === "closed" && !canClose))
    want = "weight";
  const [shown, setShown] = useState({ entryId, show: want });
  // Your figure never waits, or you'd still do the last exercise. The bar just
  // used goes back in its rack before the deck closes.
  if (shown.entryId !== entryId)
    setShown({
      entryId,
      show: shown.show === "figure" ? "weight" : shown.show,
    });
  const show =
    shown.entryId !== entryId && shown.show === "figure"
      ? "weight"
      : shown.show;

  // Fingers on what the deck puts away, and on any part of the screen.
  const loading = useRef({ down: false, atMs: 0 });
  const screen = useRef({ down: false, atMs: 0 });
  const quietMs = useCallback(() => quietFor(loading.current), []);
  useEffect(() => {
    if (want === show || busy) return;
    const closing = want === "closed";
    const ready = Date.now() + (closing ? (still ? TICK_MS : RACK_MS) : 0);
    let t: ReturnType<typeof setTimeout>;
    const look = () => {
      const quiet = closing
        ? LOADED_MS - quietMs()
        : TURNED_MS - quietFor(screen.current);
      const left = Math.max(ready - Date.now(), quiet);
      if (left > 0) t = setTimeout(look, left);
      else setShown({ entryId, show: want });
    };
    look();
    return () => clearTimeout(t);
  }, [want, show, busy, still, entryId, quietMs]);

  return {
    show,
    canClose,
    resting: running && restingHere,
    quietMs,
    swap: () => {
      const next =
        show === "closed"
          ? "weight"
          : canClose
            ? "closed"
            : show === "figure"
              ? "weight"
              : "figure";
      setAsked({ moment, show: next });
      setShown({ entryId, show: next });
    },
    touch: (down) => {
      loading.current = { down, atMs: Date.now() };
    },
    moved: () => {
      loading.current.atMs = Date.now();
    },
    touchScreen: (down) => {
      screen.current = { down, atMs: Date.now() };
    },
  };
}
