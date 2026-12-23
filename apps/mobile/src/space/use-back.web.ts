import { useFocusEffect } from "expo-router";
import { useCallback } from "react";

/** Newest first, like the phone's: what opened last closes first. */
const stack: (() => boolean)[] = [];
const onKey = (e: KeyboardEvent) => {
  if (e.key === "Escape") [...stack].reverse().some((f) => f());
};

/** The browser's back button belongs to the router. Escape stands in for the phone's. */
export function useBack(onBack: () => boolean): void {
  useFocusEffect(
    useCallback(() => {
      if (stack.length === 0) window.addEventListener("keydown", onKey);
      stack.push(onBack);
      return () => {
        stack.splice(stack.lastIndexOf(onBack), 1);
        if (stack.length === 0) window.removeEventListener("keydown", onKey);
      };
    }, [onBack]),
  );
}
