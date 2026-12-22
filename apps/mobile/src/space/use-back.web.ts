import { useFocusEffect } from "expo-router";
import { useCallback } from "react";

/** The browser's back button belongs to the router. Escape stands in for the phone's. */
export function useBack(onBack: () => boolean): void {
  useFocusEffect(
    useCallback(() => {
      const onKey = (e: KeyboardEvent) => {
        if (e.key === "Escape") onBack();
      };
      window.addEventListener("keydown", onKey);
      return () => window.removeEventListener("keydown", onKey);
    }, [onBack]),
  );
}
