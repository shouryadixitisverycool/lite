// Made-up settings for the versions. They live outside the screens, so a flip or a page keeps them.
import { confirmAction } from "@/ui/question";
import { makeStore } from "../../menus/store";
import { useSwitch } from "../../state";

/** Sound and Vibration as one choice. */
export type Alert = "silent" | "vibrate" | "sound" | "both";

export const FRIEND_ALERTS = {
  started: "Starts training",
  finished: "Finishes a workout",
  pr: "Hits a PR",
  reaction: "Reacts to you",
  comment: "Comments on you",
} as const;
export type FriendAlert = keyof typeof FRIEND_ALERTS;

export const prefs = makeStore({
  name: "Robin",
  unit: "kg" as "kg" | "lb",
  onlyMe: false,
  restOn: true,
  rest: 90,
  counts: "down" as "down" | "up",
  alert: "vibrate" as Alert,
  buzz: "short" as "short" | "long",
  rings: "once" as "once" | "on",
  restAwake: false,
  /** Exercises with a rest of their own. */
  rests: [
    { name: "Barbell Squat", seconds: 180 },
    { name: "Bench Press", seconds: 150 },
    { name: "Lateral Raise", seconds: 60 },
  ],
  zenQuiet: false,
  zenAwake: true,
  zenEvery: false,
  alerts: {
    started: true,
    finished: true,
    pr: true,
    reaction: true,
    comment: true,
  } as Record<FriendAlert, boolean>,
  /** What only shows with the "trouble" switch. */
  refused: [
    { id: "1", what: "Set", why: "Reps can't be more than 9,999." },
    { id: "2", what: "Workout", why: "The routine was deleted." },
  ],
  blocked: true,
  late: true,
  quietBlocked: true,
  devices: [
    { id: "phone", name: "Pixel", about: "Android, active now", here: true },
    { id: "tablet", name: "Tablet", about: "Android, 3 days ago", here: false },
  ],
});

/** The settings, without the trouble unless the lab's switch asks for it. */
export function usePrefs() {
  const all = prefs.use();
  const trouble = useSwitch("state") === "trouble";
  return {
    ...all,
    refused: trouble ? all.refused : [],
    blocked: trouble && all.blocked,
    late: trouble && all.late,
    quietBlocked: trouble && all.quietBlocked,
    skipped: trouble ? 3 : 0,
  };
}

export const ALERTS = [
  { value: "silent", label: "Silent" },
  { value: "vibrate", label: "Vibrate" },
  { value: "sound", label: "Sound" },
  { value: "both", label: "Both" },
] as const;

export const alertsOn = (alerts: Record<FriendAlert, boolean>) =>
  Object.values(alerts).filter(Boolean).length;

export async function clearRefused() {
  const ok = await confirmAction({
    title: "Clear all these messages?",
    message: "The changes stay on this phone, and won't be sent again.",
    confirm: "Clear all",
    destructive: true,
  });
  if (ok) prefs.set({ refused: [] });
}

export async function revoke(id: string, name: string) {
  const ok = await confirmAction({
    title: `Revoke ${name}?`,
    message: "It's signed out and stops syncing.",
    confirm: "Revoke",
    destructive: true,
  });
  if (ok)
    prefs.set({ devices: prefs.get().devices.filter((d) => d.id !== id) });
}

/** It only asks. The lab has no account to sign out of. */
export const signOut = () =>
  confirmAction({
    title: "Sign out?",
    message: "Your workouts stay on this phone.",
    confirm: "Sign out",
    destructive: true,
  });
