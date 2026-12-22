import { router } from "expo-router";
import { workoutScreen } from "@/workout/workout-on-stack";

/** A tap on the rest notification goes back to the open workout screen. A link alone would push a second one. */
export function redirectSystemPath({
  path,
  initial,
}: {
  path: string;
  initial: boolean;
}) {
  if (initial || path !== "lite://workout" || !workoutScreen.onStack)
    return path;
  router.dismissTo("/workout");
  return null;
}
