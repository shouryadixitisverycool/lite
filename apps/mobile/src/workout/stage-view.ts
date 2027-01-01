// Whether the 3D area shows the weight or you, or is closed. It closes while you
// rest, so the list gets its room, and the deck shrinks to a small card. By hand
// it closes and opens at any time. By itself nothing moves under a finger.
import type { RestTimer, Uuid } from "@lite/core";
import { useCallback, useEffect, useRef, useState } from "react";
import { AccessibilityInfo, AppState, Keyboard, Platform } from "react-native";
import { useReduceMotion } from "@/ui/reduce-motion";

/** Long enough to see the bar land in its rack first. */
export const RACK_MS = 1400;
/** You see that the set counted before anything moves. */
const TICK_MS = 500;
/** This long without a touch, you're done loading. */
const LOADED_MS = 4000;
/** This long without a touch on the screen, nothing is under a finger. */
const TURNED_MS = 800;
/** How often to look whether the finger is gone. */
const FINGER_MS = 100;

type Show = "weight" | "figure" | "closed";

/** Closed by hand while the deck wouldn't close by itself. It stays so for the next exercises too. */
const IDLE = "idle";

interface Asked {
  moment: string;
  show: Show;
}

// Kept outside the screen, so leaving the workout and coming back in the same
// rest doesn't change the deck.
let askedInRest: Asked | null = null;
/** Null until the phone answers. */
let readerOn: boolean | null = Platform.OS === "web" ? false : null;

/** For tests, where one workout follows another at the same time of day. */
export function forgetStageView(): void {
  askedInRest = null;
  readerOn = null;
}

export interface StageView {
  /** `closed` while you rest, when large text needs the room, or by hand: no 3D, and the deck is a small card. */
  show: Show;
  /** Still open, but it's about to close by itself. */
  closing: boolean;
  /** The weight can make way for you, and back. Not in a rest, or when large text needs the room. */
  canSwap: boolean;
  /** You're resting from a set of this exercise, and the time isn't up. */
  resting: boolean;
  /** Shows you instead of the weight, or the weight again. */
  swap(): void;
  /** You closed the deck without a rest, so only you or the next rest change it. */
  closedByHand: boolean;
  /** Closes it again like that, after you undo the set whose rest took that over. */
  closeAgain(): void;
  /** Closes or opens the deck by hand. */
  setClosed(closed: boolean): void;
  /** A finger went down on the 3D area or the slider, or came off them. */
  touch(down: boolean): void;
  /** The weight changed by hand. */
  moved(): void;
  /** The same as `touch`, for a finger anywhere on the screen. `first` when no other one was down. */
  touchScreen(down: boolean, first?: boolean): void;
  /** A finger started or stopped sliding the tray of plates. */
  drag(on: boolean): void;
  /** The slider went away, and a finger on it never says that it went. */
  letGo(): void;
  /** The same as `drag`, for the list. */
  dragScreen(on: boolean): void;
  /** Milliseconds since the last touch or change. 0 while a finger is down. */
  quietMs(): number;
}

/** A scroll cancels the touch it came from, before or after it starts, so it counts on its own. */
interface Hand {
  down: boolean;
  dragging: boolean;
  atMs: number;
}

const quietFor = (hand: Hand) =>
  hand.down || hand.dragging ? 0 : Date.now() - hand.atMs;

const noHand = (atMs: number): Hand => ({ down: false, dragging: false, atMs });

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
export function useScreenReader(): boolean | null {
  const [on, setOn] = useState(readerOn);
  useEffect(() => {
    // A browser can't tell, and react-native-web always says yes.
    if (Platform.OS === "web") return;
    const answer = (now: boolean) => {
      readerOn = now;
      setOn(now);
    };
    AccessibilityInfo.isScreenReaderEnabled().then(answer, () => answer(false));
    const sub = AccessibilityInfo.addEventListener(
      "screenReaderChanged",
      answer,
    );
    return () => sub.remove();
  }, []);
  return on;
}

export function useStageView({
  entryId,
  swaps,
  closes,
  closesItself,
  tight,
  rest,
  restingHere,
  busy,
}: {
  /** The exercise in the 3D area. */
  entryId: Uuid | null;
  /** There's a weight and you to show. If not, there is only one of them. */
  swaps: boolean;
  /** There's a deck that can be closed by hand. */
  closes: boolean;
  /** There's a set to rest for, with a 3D area or a stepper to put away. */
  closesItself: boolean;
  /** Large text leaves the list no room beside an open deck, so the deck closes by itself without a rest too. */
  tight: boolean;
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
  const auto = closesItself && (running || tight);
  // What you asked for holds until a rest starts or ends. Outside a rest,
  // another exercise ends it too, unless you closed the deck.
  const moment = running ? `rest ${rest?.startedAt}` : `${entryId} ${swaps}`;
  const [asked, setAsked] = useState<Asked | null>(null);
  const canSwap = swaps && !auto;
  const stands = (a: Asked) =>
    (a.moment === moment || (a.moment === IDLE && !(running && auto))) &&
    (a.show === "closed" ? closes : a.show === "weight" || canSwap);
  // Gone for good, or it would come back after the rest.
  // With large text, a deck you opened in a rest stays open after it, for the set you're about to do.
  // With a screen reader, a rest that starts doesn't open what you closed. Its end does.
  if (asked && !stands(asked)) {
    const stays = running
      ? auto && closes && reader !== false && asked.show === "closed"
      : tight && asked.show === "weight" && asked.moment.startsWith("rest ");
    setAsked(stays ? { moment, show: asked.show } : null);
  }
  const held = asked ?? askedInRest;
  const holds = held !== null && stands(held);
  let want: Show = auto && (tight || reader === false) ? "closed" : "weight";
  if (holds) want = held.show;
  const [shown, setShown] = useState({ entryId, show: want });
  // Large text starts it closed for a screen reader too. Once you open it, it stays open until you close it.
  if (
    !holds &&
    reader !== false &&
    shown.entryId !== null &&
    shown.show !== "closed"
  )
    want = "weight";
  // Your figure never waits, or you'd still do the last exercise. The bar just
  // used goes back in its rack before the deck closes. With no deck before, as
  // when the workout opens, there's nothing to wait for.
  if (shown.entryId !== entryId)
    setShown({
      entryId,
      show:
        shown.entryId === null
          ? want
          : shown.show === "figure"
            ? "weight"
            : shown.show,
    });
  const show =
    (shown.entryId !== entryId && shown.show === "figure") ||
    (shown.show === "closed" && !closes)
      ? "weight"
      : shown.show;

  // Fingers on what the deck puts away, and on any part of the screen.
  const loading = useRef(noHand(0));
  const screen = useRef(noHand(0));
  const quietMs = useCallback(() => quietFor(loading.current), []);
  const letGo = useCallback(() => {
    if (quietFor(loading.current) === 0) loading.current = noHand(Date.now());
  }, []);
  // Android doesn't say when it takes a drag away, for example to switch apps.
  useEffect(() => {
    const sub = AppState.addEventListener("change", (state) => {
      if (state === "active") return;
      for (const hand of [loading, screen])
        if (quietFor(hand.current) === 0) hand.current = noHand(Date.now());
    });
    return () => sub.remove();
  }, []);
  // What goes away under a finger never says that the finger went. A number
  // typed on the pad counts as loading, so the wait starts when the pad closes.
  const away = busy || show === "closed" || entryId === null;
  useEffect(() => {
    if (away)
      return () => {
        loading.current = noHand(Date.now());
      };
  }, [away]);
  useEffect(() => {
    if (want === show || busy) return;
    const closing = want === "closed";
    const ready = Date.now() + (closing ? (still ? TICK_MS : RACK_MS) : 0);
    let t: ReturnType<typeof setTimeout>;
    const look = () => {
      let quiet = closing
        ? LOADED_MS - quietMs()
        : TURNED_MS - quietFor(screen.current);
      if (closing && quietFor(screen.current) === 0)
        quiet = Math.max(quiet, FINGER_MS);
      // You're typing a note, and the deck would move it.
      if (Keyboard.isVisible()) quiet = Math.max(quiet, TURNED_MS);
      const left = Math.max(ready - Date.now(), quiet);
      if (left > 0) t = setTimeout(look, left);
      else setShown({ entryId, show: want });
    };
    look();
    return () => clearTimeout(t);
  }, [want, show, busy, still, entryId, quietMs]);

  const ask = (next: Show) => {
    const now: Asked = {
      moment: next === "closed" && !(running && auto) ? IDLE : moment,
      show: next,
    };
    if (running && now.moment === moment) askedInRest = now;
    setAsked(now);
    setShown({ entryId, show: next });
  };

  return {
    show,
    closing: want === "closed" && show !== "closed",
    canSwap,
    resting: running && restingHere,
    quietMs,
    letGo,
    closedByHand: asked?.moment === IDLE,
    closeAgain: () => setAsked({ moment: IDLE, show: "closed" }),
    swap: () => ask(show === "figure" ? "weight" : "figure"),
    setClosed: (closed) => ask(closed ? "closed" : "weight"),
    touch: (down) => {
      loading.current = { ...loading.current, down, atMs: Date.now() };
    },
    moved: () => {
      loading.current.atMs = Date.now();
    },
    touchScreen: (down, first) => {
      screen.current = { ...screen.current, down, atMs: Date.now() };
      // Android doesn't always say that a drag ended, but by now it has.
      if (first) loading.current.dragging = screen.current.dragging = false;
    },
    drag: (dragging) => {
      loading.current = { ...loading.current, dragging, atMs: Date.now() };
    },
    dragScreen: (dragging) => {
      screen.current = { ...screen.current, dragging, atMs: Date.now() };
    },
  };
}
