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
 * `showSet` and each row's `onRowLayout`.
 */
export function useRevealAdded() {
  const ref = useRef<ScrollViewInstance>(null);
  const offset = useRef(0);
  const height = useRef(0);
  // Where each set's row is in the list, so the one the deck moves to comes into view.
  const entryTop = useRef(new Map<Uuid, number>());
  const rows = useRef(new Map<Uuid, { y: number; height: number }>());
  const shown = useRef<{ id: Uuid; atMs: number } | null>(null);
  const scrollToShown = useCallback(() => {
    const id = shown.current?.id;
    const top = id && entryTop.current.get(id);
    const row = id && rows.current.get(id);
    if (top === undefined || !row || height.current === 0) return;
    const y = Number(top) + row.y;
    const below = y + row.height + 8 - height.current;
    if (y < offset.current) ref.current?.scrollTo({ y: Math.max(0, y - 8) });
    else if (below > offset.current) ref.current?.scrollTo({ y: below });
  }, []);
  const showSet = useCallback(
    (id: Uuid) => {
      shown.current = { id, atMs: Date.now() };
      // The next exercise's rows get their places after this render.
      const frame = requestAnimationFrame(scrollToShown);
      return () => cancelAnimationFrame(frame);
    },
    [scrollToShown],
  );
  return {
    /** Brings a set into view. Returns its cancel. */
    showSet,
    onRowLayout: (id: Uuid, e: LayoutChangeEvent) => {
      const { y, height } = e.nativeEvent.layout;
      rows.current.set(id, { y, height });
    },
    list: {
      testID: "workout-list",
      ref,
      onScroll: (e: NativeSyntheticEvent<NativeScrollEvent>) => {
        offset.current = e.nativeEvent.contentOffset.y;
      },
      scrollEventThrottle: 16,
      onLayout: (e: LayoutChangeEvent) => {
        height.current = e.nativeEvent.layout.height;
        // The rest bar that comes with a ticked set makes the list shorter just after.
        if (shown.current && Date.now() - shown.current.atMs < 1000)
          requestAnimationFrame(scrollToShown);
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
