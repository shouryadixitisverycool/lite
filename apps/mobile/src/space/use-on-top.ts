import { useNavigation } from "expo-router";
import { useCallback, useEffect, useRef } from "react";

/**
 * Says whether this screen is still the one you're on. Ask before a slow
 * request navigates. Mounted isn't enough: a page you've left stays mounted
 * while it shrinks away, and one you opened something over stays too.
 */
export function useOnTop(): () => boolean {
  const navigation = useNavigation();
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  return useCallback(
    () => mounted.current && navigation.isFocused(),
    [navigation],
  );
}
