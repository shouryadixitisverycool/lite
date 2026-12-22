import { useRef } from "react";
import type {
  LayoutChangeEvent,
  NativeScrollEvent,
  NativeSyntheticEvent,
  ScrollViewInstance,
} from "react-native";

interface Entry {
  sets: readonly { id: string }[];
}

/**
 * Scrolls a set or exercise you added into view when it lands below the list's
 * edge. Spread `list` on the ScrollView, call `expectSet` before the add, and
 * give each entry in the list `onEntryLayout`. A set that another device adds
 * doesn't move the list.
 */
export function useRevealAdded() {
  const ref = useRef<ScrollViewInstance>(null);
  const offset = useRef(0);
  const height = useRef(0);
  // The sets there were before the add, until the new one shows up.
  const before = useRef<ReadonlySet<string> | null>(null);
  return {
    list: {
      testID: "workout-list",
      ref,
      onScroll: (e: NativeSyntheticEvent<NativeScrollEvent>) => {
        offset.current = e.nativeEvent.contentOffset.y;
      },
      scrollEventThrottle: 16,
      onLayout: (e: LayoutChangeEvent) => {
        height.current = e.nativeEvent.layout.height;
      },
    },
    expectSet: (entries: readonly Entry[]) => {
      before.current = new Set(entries.flatMap((e) => e.sets.map((s) => s.id)));
    },
    onEntryLayout: (entry: Entry, e: LayoutChangeEvent) => {
      const known = before.current;
      if (!known || entry.sets.every((s) => known.has(s.id))) return;
      before.current = null;
      const { y, height: entryHeight } = e.nativeEvent.layout;
      // The new set can bring the deck with it, and the list's own smaller size may come after this one.
      requestAnimationFrame(() => {
        const top = y + entryHeight - height.current;
        if (top > offset.current) ref.current?.scrollTo({ y: top });
      });
    },
  };
}
