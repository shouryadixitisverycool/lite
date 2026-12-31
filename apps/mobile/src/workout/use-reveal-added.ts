import type { Uuid } from "@lite/core";
import { useCallback, useRef } from "react";
import type {
  LayoutChangeEvent,
  NativeScrollEvent,
  NativeSyntheticEvent,
  ScrollViewInstance,
} from "react-native";

// The set last added on this phone, until the workout's list shows it.
let wanted: Uuid | null = null;

/** Marks a set about to be added, also an exercise's first, for the list to scroll to. Returns its id. */
export function revealSet(id: Uuid): Uuid {
  wanted = id;
  return id;
}

/**
 * Scrolls a set or exercise you added into view when it lands below the list's
 * edge. Spread `list` on the ScrollView, give each entry in it `onEntryLayout`,
 * and pass the new set's id through `revealSet`. A set that another device adds
 * doesn't move the list. The set in the deck scrolls into view too, through
 * `showSet`, each row's `onRowLayout` and each value's `onValueLayout`.
 */
export function useRevealAdded() {
  const deckAtMs = useRef(0);
  const ref = useRef<ScrollViewInstance>(null);
  const offset = useRef(0);
  /** The list itself, and how much of its lower end the deck covers. */
  const frame = useRef(0);
  const cover = useRef(0);
  /** Everything in the list, and what of that it keeps free at its end for the deck. */
  const content = useRef(0);
  const room = useRef(0);
  /** All above that room. */
  const body = useRef(0);
  /** The same two once the exercise and the deck that are closing have closed. Null while they aren't. */
  const nextBody = useRef<number | null>(null);
  const nextRoom = useRef<number | null>(null);
  // Where each set's row is in the list, so the one the deck moves to comes into view.
  const entryTop = useRef(new Map<Uuid, number>());
  const rows = useRef(new Map<Uuid, { y: number; height: number }>());
  // A set and its drops share a row, which can be taller than the list. This is each one's place in it.
  const values = useRef(
    new Map<Uuid, { rowId: Uuid; y: number; height: number }>(),
  );
  // `atMs` is when its row first had a place. A phone busy with its first 3D takes a while.
  const shown = useRef<{
    id: Uuid;
    above: Uuid | null;
    atMs: number | null;
  } | null>(null);
  const seen = () => frame.current - cover.current;
  /** The furthest it scrolls once nothing moves. Null when it isn't laid out. */
  const furthest = useCallback(() => {
    if (frame.current === 0 || content.current === 0) return null;
    const height =
      (nextBody.current ?? body.current) + (nextRoom.current ?? room.current);
    return Math.max(0, height - frame.current);
  }, []);
  /** Never past the end, where the list would jump back once a drawer or the deck has closed. */
  const scrollTo = useCallback(
    (y: number) => {
      ref.current?.scrollTo({ y: Math.min(y, furthest() ?? y) });
    },
    [furthest],
  );
  /** Its end comes up past what you see, so it goes there along with the drawer or the deck. */
  const followEnd = () => {
    const last = furthest();
    if (last !== null && offset.current > last) scrollTo(last);
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: `seen` only reads refs
  const scrollToShown = useCallback(() => {
    const id = shown.current?.id;
    const value = id && values.current.get(id);
    const rowId = value ? value.rowId : id;
    const top = rowId && entryTop.current.get(rowId);
    const row = rowId && rows.current.get(rowId);
    const height = seen();
    if (top === undefined || !row || height <= 0) return;
    if (shown.current) shown.current.atMs ??= Date.now();
    const part =
      value && row.height + 8 > height
        ? { y: row.y + value.y, height: value.height }
        : row;
    const y = Number(top) + part.y;
    const below = y + part.height + 8 - height;
    // The exercise you just left stays too, when both fit.
    const above = entryTop.current.get(shown.current?.above ?? "");
    if (
      above !== undefined &&
      above < offset.current &&
      y + part.height + 8 - above <= height
    )
      scrollTo(above);
    else if (y < offset.current) scrollTo(Math.max(0, y - 8));
    else if (below > offset.current) scrollTo(below);
  }, [scrollTo]);
  const showSet = useCallback(
    (id: Uuid, above: Uuid | null = null) => {
      shown.current = { id, above, atMs: null };
      // The next exercise's rows get their places after this render.
      const next = requestAnimationFrame(scrollToShown);
      return () => {
        cancelAnimationFrame(next);
        // Its exercise closed, so nothing of it has to stay in view.
        if (shown.current?.id === id) shown.current = null;
      };
    },
    [scrollToShown],
  );
  /** Places still settle just after the deck moves, and when the screen opens. */
  const settle = () => {
    const s = shown.current;
    if (s && (s.atMs === null || Date.now() - s.atMs < 1000))
      requestAnimationFrame(scrollToShown);
  };
  /** The deck or its pad opened. Its set stays in view, unless you had scrolled away from it. */
  const lessSeen = (before: number) => {
    const id = shown.current?.id;
    // A drop is in its set's row.
    const rowId = id && (values.current.get(id)?.rowId ?? id);
    const row = rowId && rows.current.get(rowId);
    const y = Number(rowId && entryTop.current.get(rowId)) + (row ? row.y : 0);
    if (!row || y < offset.current || y + row.height > offset.current + before)
      return false;
    requestAnimationFrame(scrollToShown);
    return true;
  };
  /** You see more of the list, or less. */
  const resized = (before: number) => {
    // The keyboard makes the list shorter too, but then you're typing somewhere else.
    const grew = Date.now() - deckAtMs.current < 1000 && seen() < before;
    // The rest bar that comes with a ticked set makes the list shorter just after.
    if (!grew || !lessSeen(before)) settle();
  };
  return {
    /** How tall everything in the list is, and that without the room at its end. */
    contentHeight: () => ({
      all: content.current,
      body: body.current,
      room: room.current,
    }),
    /** An exercise opens or closes, and this is how tall all above that room will be. Null once it has. */
    contentWillBe: (height: number | null) => {
      nextBody.current = height;
      if (height !== null) followEnd();
    },
    /** What the list keeps free at its end now, and once a closing deck has closed. */
    setRoom: (now: number, next: number | null) => {
      room.current = now;
      nextRoom.current = next;
      if (next !== null) followEnd();
    },
    /** How much of the list's lower end is under the deck, or will be once it stands still. */
    setCover: (height: number) => {
      const before = seen();
      cover.current = height;
      if (seen() !== before) resized(before);
    },
    /** The deck or its pad is about to open. */
    deckGrows: useCallback(() => {
      deckAtMs.current = Date.now();
    }, []),
    /** You just added this exercise, or a set to it, on this phone. */
    isNew: (entry: { sets: readonly { id: Uuid }[] }) =>
      entry.sets.some((s) => s.id === wanted),
    /** Brings a set into view, and the exercise of the set `above` with it if there's room. Returns its cancel. */
    showSet,
    onRowLayout: (id: Uuid, e: LayoutChangeEvent) => {
      const { y, height } = e.nativeEvent.layout;
      rows.current.set(id, { y, height });
      const shownId = shown.current?.id;
      if (shownId && (values.current.get(shownId)?.rowId ?? shownId) === id)
        settle();
    },
    onValueLayout: (id: Uuid, rowId: Uuid, e: LayoutChangeEvent) => {
      const { y, height } = e.nativeEvent.layout;
      values.current.set(id, { rowId, y, height });
      if (id === shown.current?.id) settle();
    },
    list: {
      testID: "workout-list",
      ref,
      onScroll: (e: NativeSyntheticEvent<NativeScrollEvent>) => {
        offset.current = e.nativeEvent.contentOffset.y;
      },
      scrollEventThrottle: 16,
      onContentSizeChange: (_: number, height: number) => {
        content.current = height;
        body.current = height - room.current;
      },
      onLayout: (e: LayoutChangeEvent) => {
        const before = seen();
        frame.current = e.nativeEvent.layout.height;
        resized(before);
      },
    },
    onEntryLayout: (
      entry: { sets: readonly { id: Uuid }[] },
      e: LayoutChangeEvent,
    ) => {
      const { y, height: entryHeight } = e.nativeEvent.layout;
      for (const s of entry.sets) entryTop.current.set(s.id, y);
      if (!entry.sets.some((s) => s.id === wanted)) return;
      wanted = null;
      // The new set can bring the deck with it, and the list's own smaller size may come after this one.
      requestAnimationFrame(() => {
        const top = y + entryHeight - seen();
        if (top > offset.current) scrollTo(top);
      });
    },
  };
}
