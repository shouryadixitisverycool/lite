import type { Uuid } from "@lite/core";
import { useRef } from "react";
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
 * doesn't move the list.
 */
export function useRevealAdded() {
  const ref = useRef<ScrollViewInstance>(null);
  const offset = useRef(0);
  const height = useRef(0);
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
    onEntryLayout: (
      entry: { sets: readonly { id: Uuid }[] },
      e: LayoutChangeEvent,
    ) => {
      if (!entry.sets.some((s) => s.id === wanted)) return;
      wanted = null;
      const { y, height: entryHeight } = e.nativeEvent.layout;
      // The new set can bring the deck with it, and the list's own smaller size may come after this one.
      requestAnimationFrame(() => {
        const top = y + entryHeight - height.current;
        if (top > offset.current) ref.current?.scrollTo({ y: top });
      });
    },
  };
}
