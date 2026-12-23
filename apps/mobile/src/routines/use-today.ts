import type { Weekday } from "@lite/core";
import { useEffect, useState } from "react";
import { AppState } from "react-native";
import { weekdayAt } from "./weekdays";

/**
 * Today's day of the week, by the phone's clock and time zone. It moves on at
 * midnight, and when the app comes back to the front, since timers stop in the
 * background and the time zone may have changed.
 */
export function useToday(): Weekday {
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
  return weekdayAt(now);
}
