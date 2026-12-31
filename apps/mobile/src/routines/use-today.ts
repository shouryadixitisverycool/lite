import type { Weekday } from "@lite/core";
import { useEffect, useState } from "react";
import { AppState } from "react-native";
import { weekdayAt } from "./weekdays";

/**
 * A moment today, by the phone's clock. It moves on at midnight, and when the
 * app comes back to the front, since timers stop in the background and the
 * time zone may have changed. Good for telling days apart, not for the time.
 */
export function useNowToday(): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const midnight = new Date(now).setHours(24, 0, 0, 0);
    const timer = setTimeout(
      () => setNow(Date.now()),
      Math.max(0, midnight - Date.now()),
    );
    return () => clearTimeout(timer);
  }, [now]);
  useEffect(() => {
    const sub = AppState.addEventListener("change", (s) => {
      if (s === "active") setNow(Date.now());
    });
    return () => sub.remove();
  }, []);
  return now;
}

/** Today's day of the week, by the phone's clock and time zone. */
export const useToday = (): Weekday => weekdayAt(useNowToday());
