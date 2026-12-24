import { router } from "expo-router";
import { isSignupLink, openSignupLink } from "@/onboarding/opened-invite";
import { workoutScreen } from "@/workout/workout-on-stack";

/**
 * A sign-up link goes to onboarding, or to a note when you have an account.
 * A tap on the rest notification goes back to the open workout screen. A link
 * alone would push a second one.
 */
export function redirectSystemPath({
  path,
  initial,
}: {
  path: string;
  initial: boolean;
}) {
  if (isSignupLink(path)) {
    openSignupLink(path);
    return initial ? "/" : null;
  }
  if (initial || path !== "lite://workout" || !workoutScreen.onStack)
    return path;
  router.dismissTo("/workout");
  return null;
}
