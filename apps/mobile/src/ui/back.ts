import { useFocusEffect } from "expo-router";
import { useCallback, useRef } from "react";
import { BackHandler } from "react-native";

/** Handles Android's back gesture while `on` and the screen is focused, instead of leaving. */
export function useBack(on: boolean, handle: () => void) {
  const latest = useRef(handle);
  latest.current = handle;
  useFocusEffect(
    useCallback(() => {
      if (!on) return;
      const sub = BackHandler.addEventListener("hardwareBackPress", () => {
        latest.current();
        return true;
      });
      return () => sub.remove();
    }, [on]),
  );
}
