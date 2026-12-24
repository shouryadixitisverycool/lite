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
  const height = useRef(0);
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
  const scrollToShown = useCallback(() => {
    const id = shown.current?.id;
    const value = id && values.current.get(id);
    const rowId = value ? value.rowId : id;
    const top = rowId && entryTop.current.get(rowId);
    const row = rowId && rows.current.get(rowId);
    if (top === undefined || !row || height.current === 0) return;
    if (shown.current) shown.current.atMs ??= Date.now();
    const part =
      value && row.height + 8 > height.current
        ? { y: row.y + value.y, height: value.height }
        : row;
    const y = Number(top) + part.y;
    const below = y + part.height + 8 - height.current;
    // The exercise you just left stays too, when both fit.
    const above = entryTop.current.get(shown.current?.above ?? "");
    if (
      above !== undefined &&
      above < offset.current &&
      y + part.height + 8 - above <= height.current
    )
      ref.current?.scrollTo({ y: above });
    else if (y < offset.current)
      ref.current?.scrollTo({ y: Math.max(0, y - 8) });
    else if (below > offset.current) ref.current?.scrollTo({ y: below });
  }, []);
  const showSet = useCallback(
    (id: Uuid, above: Uuid | null = null) => {
      shown.current = { id, above, atMs: null };
      // The next exercise's rows get their places after this render.
      const frame = requestAnimationFrame(scrollToShown);
      return () => cancelAnimationFrame(frame);
    },
    [scrollToShown],
  );
  /** Places still settle just after the deck moves, and when the screen opens. */
  const settle = () => {
    const s = shown.current;
    if (s && (s.atMs === null || Date.now() - s.atMs < 1000))
      requestAnimationFrame(scrollToShown);
  };
  return {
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
      onLayout: (e: LayoutChangeEvent) => {
        const before = height.current;
        height.current = e.nativeEvent.layout.height;
        // The deck or its pad opened. Its set stays in view, unless you had scrolled away from it.
        // The keyboard makes the list shorter too, but then you're typing somewhere else.
        const id = shown.current?.id;
        // A drop is in its set's row.
        const rowId = id && (values.current.get(id)?.rowId ?? id);
        const row = rowId && rows.current.get(rowId);
        const y =
          Number(rowId && entryTop.current.get(rowId)) + (row ? row.y : 0);
        if (
          row &&
          Date.now() - deckAtMs.current < 1000 &&
          height.current < before &&
          y >= offset.current &&
          y + row.height <= offset.current + before
        )
          requestAnimationFrame(scrollToShown);
        // The rest bar that comes with a ticked set makes the list shorter just after.
        else settle();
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
        const top = y + entryHeight - height.current;
        if (top > offset.current) ref.current?.scrollTo({ y: top });
      });
    },
  };
}
