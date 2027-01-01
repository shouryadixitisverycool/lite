// What the Routines page shows: which routine, under which folder, and the words
// about its days. Free of React Native so vitest runs it in Node.
import {
  type ReadRoutinesResult,
  type RoutineFolderView,
  type RoutineSummary,
  readCustomExercises,
  readRoutine,
  type SqlDatabase,
  type Uuid,
  type Weekday,
} from "@lite/core";
import { whenLabel } from "../friends/logic";
import { type LiftView, plannedLifts } from "../home/lifts";
import { homePlan } from "../home/plan";
import { type Routines, readRoutinesToStart } from "../workout/start-plan";
import { groupRoutines } from "./logic";
import { spokenWeekdays, WEEKDAYS, weekdayAt } from "./weekdays";

export interface RoutinePage extends Routines {
  lifts: ReadonlyMap<Uuid, LiftView[]>;
  /** When each was last finished, however long ago. `finishedMs` only looks back so far. */
  lastMs: ReadonlyMap<Uuid, number>;
}

/** Goes through every workout, so only when a routine isn't among the latest ones. */
async function readLastMs(
  db: SqlDatabase,
  ownerId: Uuid,
  { list, finishedMs }: Routines,
): Promise<ReadonlyMap<Uuid, number>> {
  if (list.routines.every((r) => finishedMs.has(r.id))) return finishedMs;
  const rows = await db.all<{ routineId: Uuid; finishedAt: string }>(
    `SELECT routine_id AS routineId, MAX(finished_at) AS finishedAt
     FROM workouts INDEXED BY workouts_owner_finished
     WHERE owner_id = ? AND finished_at IS NOT NULL
       AND routine_id IS NOT NULL
     GROUP BY routine_id`,
    [ownerId],
  );
  const last = new Map(finishedMs);
  for (const { routineId, finishedAt } of rows) {
    const ms = Date.parse(finishedAt);
    if (!last.has(routineId) && !Number.isNaN(ms)) last.set(routineId, ms);
  }
  return last;
}

/** Everything the page needs, so another routine is there at once. Run it inside `store.read()`. */
export async function readRoutinePage(
  db: SqlDatabase,
  ownerId: Uuid,
): Promise<RoutinePage> {
  const routines = await readRoutinesToStart(db, ownerId);
  const customs = new Map(
    (await readCustomExercises(db, ownerId, { includeArchived: true })).map(
      (e) => [e.id, e],
    ),
  );
  const lifts = new Map<Uuid, LiftView[]>();
  for (const { id } of routines.list.routines) {
    const r = await readRoutine(db, { ownerId, routineId: id });
    if (r) lifts.set(id, plannedLifts(r, customs));
  }
  return {
    ...routines,
    lifts,
    lastMs: await readLastMs(db, ownerId, routines),
  };
}

/** The tab of the routines in no folder. */
export const OTHER = "other";

export interface FolderTab {
  key: Uuid | typeof OTHER;
  name: string;
  /** Null for the routines in no folder. */
  folder: RoutineFolderView | null;
  routines: RoutineSummary[];
}

/** One for each folder, empty ones too, then the routines in none. */
export function folderTabs(list: ReadRoutinesResult): FolderTab[] {
  const { folders, unfiled } = groupRoutines(list);
  const tabs: FolderTab[] = folders.map(({ folder, routines }) => ({
    key: folder.id,
    name: folder.name,
    folder,
    routines,
  }));
  if (unfiled.length > 0)
    tabs.push({ key: OTHER, name: "Other", folder: null, routines: unfiled });
  return tabs;
}

/** What you picked. A routine keeps its place, so its neighbour shows once it's deleted. */
export interface Picked {
  tab: FolderTab["key"];
  index: number;
  id: Uuid | null;
}

export interface Place {
  tab: FolderTab;
  index: number;
  /** Null in an empty folder. */
  routine: RoutineSummary | null;
}

/**
 * Where the page is. Until you pick something, that's today's routine that's
 * still to do, or the one that comes next, the same one Home shows. A routine that moves to
 * another folder takes the page with it. Null with no routines and no folders.
 */
export function placeOf(
  tabs: readonly FolderTab[],
  picked: Picked | null,
  page: Routines,
  nowMs: number,
): Place | null {
  const find = (id: Uuid | null | undefined): Place | null => {
    for (const tab of tabs) {
      const index = tab.routines.findIndex((r) => r.id === id);
      const routine = tab.routines[index];
      if (routine) return { tab, index, routine };
    }
    return null;
  };
  if (picked) {
    const there = find(picked.id);
    if (there) return there;
    const tab = tabs.find((t) => t.key === picked.tab);
    if (tab) {
      const index = Math.max(
        0,
        Math.min(picked.index, tab.routines.length - 1),
      );
      return { tab, index, routine: tab.routines[index] ?? null };
    }
  }
  const { today, next } = homePlan(page, nowMs);
  const first = find((today[0] ?? next?.routine)?.id);
  const [tab] = tabs;
  return first ?? (tab ? { tab, index: 0, routine: null } : null);
}

const short = (day: Weekday): string =>
  WEEKDAYS.find((d) => d.day === day)?.short ?? "";

/** "Today, then Thu", "Next on Mon", "Done today, next on Thu", or when you last did it for one with no days. */
export function whenText(
  { weekdays }: Pick<RoutineSummary, "weekdays">,
  finishedMs: number | undefined,
  nowMs: number,
): string {
  const today = weekdayAt(nowMs);
  const last = finishedMs === undefined ? null : whenLabel(finishedMs, nowMs);
  const done = last === "Today";
  if (weekdays.length === 0) {
    if (last === null) return "Not done yet";
    return `Done ${last === "Today" || last === "Yesterday" ? last.toLowerCase() : last}`;
  }
  if (weekdays.length === 7) return done ? "Done today" : "Every day";
  const ahead = (d: Weekday) => (d - today + 7) % 7;
  const days = [...weekdays].sort((a, b) => ahead(a) - ahead(b));
  const planned = days[0] === today;
  const rest = (planned ? days.slice(1) : days).map(short);
  // Done on its only day, or on a day it isn't planned for.
  if (done)
    return rest.length > 0
      ? `Done today, next on ${rest.join(", ")}`
      : "Done today";
  if (planned)
    return rest.length > 0 ? `Today, then ${rest.join(", ")}` : "Today";
  const [next, ...later] = rest;
  return later.length > 0
    ? `Next on ${next}, then ${later.join(", ")}`
    : `Next on ${next}`;
}

/** `whenText` for a screen reader, with whole names for the days: "Monday, Thursday, today, Done today". */
export function spokenWhen(
  routine: Pick<RoutineSummary, "weekdays">,
  finishedMs: number | undefined,
  nowMs: number,
): string {
  const days = spokenWeekdays(routine.weekdays, weekdayAt(nowMs));
  if (days === null) return whenText(routine, finishedMs, nowMs);
  const done =
    finishedMs !== undefined && whenLabel(finishedMs, nowMs) === "Today";
  return done ? `${days}, Done today` : days;
}

/**
 * How wide a letter of the condensed face is, for each point of its size,
 * rounded up. Letters it doesn't have come from the phone's own, wider face.
 */
const letter = (ch: string): number => {
  const code = ch.codePointAt(0) ?? 0;
  // Emoji, and arrows, stars and other signs as wide.
  if (code >= 0x1f000 || (code >= 0x2030 && /[\p{S}\p{N}\u2030]/u.test(ch)))
    return 1.3;
  if (code >= 0x2e80) return 1;
  // Vietnamese is in the condensed face, and as wide as without its marks.
  if (code >= 0x1ea0 && code <= 0x1ef9) return letter(ch.normalize("NFD"));
  // Arabic and others with very wide letters, so a name of those is smaller than it could be.
  if (code >= 0x530 && code < 0x2000) return 1.4;
  if (code >= 0x370) {
    if (/[ЖМФШЩЫЮЉЊҖжмфшщыюљњҗ]/.test(ch)) return 1.35;
    return /\p{Lu}/u.test(ch) ? 1.05 : 0.88;
  }
  if (ch === " ") return 0.2;
  if (
    /[MWmw%@\u2014\u2026\u00bc-\u00be\u0174\u0175\u0132\u0152\u0153\u00c6\u00e6]/.test(
      ch,
    )
  )
    return 0.77;
  if (/[Iijltfr.,:;'!|/-]/.test(ch)) return 0.28;
  if (/[\u2015\u01c4-\u01cc\u01f1-\u01f3\u01fc\u01fd]/.test(ch)) return 1;
  if (/\p{S}/u.test(ch)) return 0.62;
  return /[\p{Lu}&#\u00b6\u00df]/u.test(ch) ? 0.54 : 0.43;
};
/** What an emoji is joined to, and its skin tone, draw as part of it. */
const JOINED = /\u200d\p{S}|[\ufe0f\u{1f3fb}-\u{1f3ff}]/gu;
const wide = (text: string): number =>
  [...text.replace(JOINED, "")].reduce((sum, ch) => sum + letter(ch), 0);

/** Chinese, Japanese and Korean break after any letter, but not before these signs. */
const PIECES =
  /[\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff\uac00-\ud7a3][\u3001\u3002\u30fc]*|[^\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff\uac00-\ud7a3]+/gu;

/** The parts of a name that stay whole, with the space before each. */
const piecesOf = (name: string): { gap: number; width: number }[] =>
  name
    .trim()
    .split(/\s+/)
    .flatMap((word) =>
      (word.match(PIECES) ?? []).map((piece, i) => ({
        gap: i === 0 ? letter(" ") : 0,
        width: wide(piece),
      })),
    );

const LINE = 1.1;

/** How many lines a name takes with `room` for each, in letter sizes. */
function linesOf(pieces: ReturnType<typeof piecesOf>, room: number): number {
  let lines = 1;
  let used = 0;
  for (const { gap, width } of pieces) {
    const more = used === 0 ? width : used + gap + width;
    if (used > 0 && more > room) {
      lines += 1;
      used = width;
    } else used = more;
  }
  return lines;
}

/** The smallest a name gets for one very long word. After that the word breaks. */
const TINY = 16;

/**
 * As big as a name goes in the words' column without breaking a word, so it
 * never runs over the figure. `least` is for a name with many words, which
 * may go below the figure's feet. One long word can take it lower.
 */
export function nameSize(
  name: string,
  { width, height }: { width: number; height: number },
  [least, most]: readonly [number, number],
): number {
  const pieces = piecesOf(name);
  const longest = Math.max(0, ...pieces.map((p) => p.width));
  const top = Math.max(TINY, Math.min(most, Math.floor(width / longest)));
  for (let size = top; size > least; size -= 2)
    if (linesOf(pieces, width / size) * size * LINE <= height) return size;
  return Math.min(least, top);
}

/**
 * How much of a line of text shows at the page's end when that cuts through
 * one, or 0. Without `lines`, a block's height says how many it has.
 */
export function cutLine(
  end: number,
  blocks: readonly {
    top: number;
    height: number;
    fontSize: number;
    lines?: number | undefined;
  }[],
): number {
  for (const { top, height, fontSize, lines } of blocks) {
    const count = lines || Math.round(height / (fontSize * LINE));
    const line = height / Math.max(1, count);
    const into = end - top;
    if (into <= 0 || into >= height) continue;
    const shows = into % line;
    // Less than 2 points missing is only the room under the letters.
    return line - shows < 2 ? 0 : shows;
  }
  return 0;
}
