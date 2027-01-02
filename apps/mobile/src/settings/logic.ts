import type {
  HevyCsvFormatError,
  HevyImportCounts,
  HevyImportProgress,
  HevyMaybeHelp,
} from "@lite/core";
import type { AccountDevice } from "@/account/client";
import { groupDigits } from "../friends/stats";
import { dayMonthLabel } from "../history/logic";
import type { RestSettings } from "../workout/rest-settings";

/** "1 workout", "3 workouts". */
export function plural(n: number, one: string, many = `${one}s`): string {
  return `${groupDigits(n)} ${n === 1 ? one : many}`;
}

/** Sound and vibration as one choice. */
export type RestAlert = "silent" | "vibrate" | "sound" | "both";

export const REST_ALERTS: readonly { value: RestAlert; label: string }[] = [
  { value: "silent", label: "Silent" },
  { value: "vibrate", label: "Vibrate" },
  { value: "sound", label: "Sound" },
  { value: "both", label: "Both" },
];

type AlertSettings = Pick<RestSettings, "sound" | "vibration">;

export function alertOf({ sound, vibration }: AlertSettings): RestAlert {
  if (sound) return vibration ? "both" : "sound";
  return vibration ? "vibrate" : "silent";
}

export const alertSettings = (alert: RestAlert): AlertSettings => ({
  sound: alert === "sound" || alert === "both",
  vibration: alert === "vibrate" || alert === "both",
});

/** Settings' line for the Friends page. `alerts` is how many are on, or null while that isn't known. */
export function friendsSummary(o: {
  onlyMe: boolean;
  blocked: boolean;
  alerts: number | null;
}): string {
  const who = o.onlyMe ? "Only you see new workouts" : "They see new workouts";
  if (o.alerts === null) return who;
  if (o.blocked) return `${who}, notifications are off`;
  return `${who}, ${o.alerts === 0 ? "no alerts" : plural(o.alerts, "alert")}`;
}

export const refusedTitle = (count: number) =>
  `Your server refused ${plural(count, "change")}`;

const ENTITY_LABELS: Record<string, string> = {
  workout: "Workout",
  exerciseEntry: "Exercise in a workout",
  set: "Set",
  customExercise: "Custom exercise",
  routine: "Routine",
  routineFolder: "Routine folder",
  bodyWeight: "Body weight",
  exerciseNote: "Exercise note",
  exerciseSetting: "Exercise setting",
  inboxMark: "Read notifications",
  profile: "Profile",
  reaction: "Reaction",
  comment: "Comment",
};

/** What kind of row a sync error is about, in words. Unknown entities from a newer app read as "Change". */
export function entityLabel(entity: string): string {
  return ENTITY_LABELS[entity] ?? "Change";
}

/** How long ago, to go after a comma: "just now", "5 min ago", "3 h ago", "18 Dec". */
export function agoLabel(ms: number, nowMs: number): string {
  const diff = Math.max(0, nowMs - ms);
  const min = Math.floor(diff / 60_000);
  if (min < 1) return "just now";
  if (min < 60) return `${min} min ago`;
  const h = Math.floor(min / 60);
  if (h < 24) return `${h} h ago`;
  const d = Math.floor(h / 24);
  if (d < 7) return d === 1 ? "yesterday" : `${d} days ago`;
  return dayMonthLabel(ms, nowMs);
}

/** A device's subtitle: "Android, active now", "iOS, 3 days ago". */
export function deviceSubtitle(
  device: { platform: string; lastSeenAt: string },
  nowMs: number,
): string {
  const platform =
    device.platform === "android"
      ? "Android"
      : device.platform === "ios"
        ? "iOS"
        : "Other";
  const seen = Date.parse(device.lastSeenAt);
  if (Number.isNaN(seen)) return platform;
  const when = nowMs - seen < 5 * 60_000 ? "active now" : agoLabel(seen, nowMs);
  return `${platform}, ${when}`;
}

/** The host for prose: "lite.example.com". */
export function serverHost(serverUrl: string): string {
  return serverUrl.replace(/^https?:\/\//i, "").replace(/\/+$/, "");
}

/** What to do about a file that isn't a Hevy export. */
export function csvErrorMessage(error: HevyCsvFormatError): {
  title: string;
  body: string;
} {
  switch (error.code) {
    case "empty":
      return {
        title: "That file is empty",
        body: "Export your workouts from Hevy again and pick the new file.",
      };
    case "missing_columns":
      return {
        title: "This doesn't look like a Hevy export",
        body: error.missingColumns?.length
          ? `It's missing ${error.missingColumns.join(", ")}. In Hevy, open Settings, then Export & import data, then Export workouts, and pick that file.`
          : "In Hevy, open Settings, then Export & import data, then Export workouts, and pick that file.",
      };
    default:
      return {
        title: "Couldn't read this CSV",
        body: `${error.message}${error.line ? ` (line ${error.line})` : ""}. Export it from Hevy again; a file edited in a spreadsheet app can break.`,
      };
  }
}

/** How many workouts the import button writes. */
export function importCount(
  counts: HevyImportCounts,
  includeAfterFirstLiteWorkout: boolean,
): number {
  return includeAfterFirstLiteWorkout
    ? counts.toImportIncludingAfterFirstLiteWorkout
    : counts.toImport;
}

/** The exercises to ask about: added weight that this import writes and that could be help. */
export function helpToAsk(
  maybeHelp: readonly HevyMaybeHelp[],
  includeAfterFirstLiteWorkout: boolean,
): readonly HevyMaybeHelp[] {
  return maybeHelp.filter(
    (e) => includeAfterFirstLiteWorkout || !e.onlyAfterFirstLiteWorkout,
  );
}

/** The running import's headline. */
export function phaseLabel(phase: HevyImportProgress["phase"]): string {
  switch (phase) {
    case "writing":
      return "Writing workouts…";
    case "recomputing":
      return "Computing PRs…";
    case "done":
      return "Done";
  }
}

/** 0 to 1 for the progress bar. Writing fills to 90%, PRs take the rest. */
export function progressFraction(p: HevyImportProgress): number {
  if (p.phase === "done") return 1;
  if (p.phase === "recomputing") return 0.95;
  if (p.workoutsTotal === 0) return 0;
  return Math.min(0.9, (p.workoutsDone / p.workoutsTotal) * 0.9);
}

/** The phone's IANA time zone, which Hevy's offset-less times are read in. */
export function deviceTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

/** This device first, then the most recently seen. */
export function sortDevices(
  devices: readonly AccountDevice[],
  currentId: string,
): AccountDevice[] {
  const isCurrent = (d: AccountDevice) => d.current || d.id === currentId;
  return [...devices].sort((a, b) => {
    if (isCurrent(a) !== isCurrent(b)) return isCurrent(a) ? -1 : 1;
    return Date.parse(b.lastSeenAt) - Date.parse(a.lastSeenAt);
  });
}
