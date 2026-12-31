// The app is silent in a browser. Chrome on Android can vibrate, and here the feel is half of the design. An iPhone's
// browser can't. The app itself would use `Haptic`, which is softer than this.
import { Haptic } from "@/ui/haptic";

export type Buzz = "tick" | "confirm" | "reject";

const MS: Record<Buzz, number | number[]> = {
  tick: 12,
  confirm: [14, 45, 28],
  reject: [30, 40, 30],
};

export function buzz(kind: Buzz): void {
  Haptic[kind]();
  if (typeof navigator !== "undefined" && "vibrate" in navigator)
    navigator.vibrate(MS[kind]);
}
