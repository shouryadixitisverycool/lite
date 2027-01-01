import type { RestTimer, SideName, Uuid } from "@lite/core";
import Storage from "expo-sqlite/kv-store";

/** A rest and the open workout it belongs to. */
export interface SavedRest {
  workoutId: Uuid;
  /** The exercise of the set that started it, or null like `setId`. */
  entryId: Uuid | null;
  /** The set that started it. Null when a preset did, or an older version saved it. */
  setId: Uuid | null;
  /** The side of a split set. Null for an even one. */
  side: SideName | null;
  timer: RestTimer;
  /** Names that set on the lock screen: "Bench press, set 2". */
  label?: string | undefined;
}

/** What rests now: one even set, or a side or both of one exercise's split sets. */
export interface SavedRests {
  rests: readonly SavedRest[];
  /** The side you do next, saved because the alarm can go off while the app is closed. Null when that's neither. */
  upNext: SideName | null;
  /** The set in the deck isn't split, so of two rests only the one that ends last shows and alerts. */
  single?: boolean | undefined;
}

export const NO_RESTS: SavedRests = { rests: [], upNext: null };

/**
 * The rest you wait for, which the strip shows large, and the other one. That's the rest of the
 * side you do next. It has none after your first left set: only the left rests, so `main` is null.
 * With neither side next, it's the one that started last. On a set that isn't split you wait for
 * one rest, the one that ends last.
 */
export function splitRests({ rests, upNext, single }: SavedRests): {
  main: SavedRest | null;
  other: SavedRest | null;
} {
  if (single)
    return {
      main: rests.reduce<SavedRest | null>(
        (a, b) => (a && a.timer.endsAt >= b.timer.endsAt ? a : b),
        null,
      ),
      other: null,
    };
  const newest = rests.reduce<SavedRest | null>(
    (a, b) => (a && a.timer.startedAt >= b.timer.startedAt ? a : b),
    null,
  );
  const main =
    newest?.side && upNext
      ? (rests.find((r) => r.side === upNext) ?? null)
      : newest;
  return { main, other: rests.find((r) => r !== main) ?? null };
}

/**
 * The rests after you log a set, with the one it starts or none. A side ends only its own rest and
 * an even one's. An even set, or one of another exercise, ends them all.
 */
export function restsAfterLog(
  { rests, single }: SavedRests,
  logged: Omit<SavedRest, "timer"> & { timer: RestTimer | null },
  upNext: SideName | null,
): SavedRests {
  const { timer } = logged;
  const kept =
    logged.side === null
      ? []
      : rests.filter(
          (r) =>
            r.side !== null &&
            r.side !== logged.side &&
            r.workoutId === logged.workoutId &&
            r.entryId === logged.entryId,
        );
  return {
    rests: timer ? [...kept, { ...logged, timer }] : kept,
    upNext: logged.side === null ? null : upNext,
    single: kept.length > 0 ? single : undefined,
  };
}

/**
 * The rests after a change to the main one, or its end (null). With no rest at all, it starts one.
 * While only one shows, its end is the end of both, and the hidden one never outlasts it: it would
 * take its place, and −15 would seem to take off less.
 */
export function changeMain(
  saved: SavedRests,
  workoutId: Uuid,
  timer: RestTimer | null,
): SavedRests {
  const { main } = splitRests(saved);
  if (main && !timer)
    return {
      ...saved,
      rests: saved.single ? [] : saved.rests.filter((r) => r !== main),
    };
  if (main && timer)
    return {
      ...saved,
      rests: saved.rests.map((r) => {
        if (r === main) return { ...r, timer };
        if (!saved.single || r.timer.endsAt < timer.endsAt) return r;
        // A ms earlier, so the one that shows stays the last.
        return { ...r, timer: { ...r.timer, endsAt: timer.endsAt - 1 } };
      }),
    };
  if (!timer || saved.rests.length > 0) return saved;
  return {
    rests: [{ workoutId, entryId: null, setId: null, side: null, timer }],
    upNext: null,
  };
}

/** The rests without the ones a set started, or without the one of this side of it. An even rest is from before the set was split, so it counts for both. A hidden rest that already ended goes with the one that showed. */
export function endRests(
  saved: SavedRests,
  setId: Uuid,
  nowMs: number,
  side: SideName | null = null,
): SavedRests {
  const rests = saved.rests.filter(
    (r) =>
      r.setId !== setId ||
      (side !== null && r.side !== null && r.side !== side),
  );
  if (rests.length === saved.rests.length) return saved;
  const { main } = splitRests(saved);
  return {
    ...saved,
    rests:
      saved.single && main && !rests.includes(main)
        ? rests.filter((r) => nowMs < r.timer.endsAt)
        : rests,
  };
}

/** What the last tap on a check logged, with the rests it ended and how those stood, for Undo. */
export interface LastLog {
  workoutId: Uuid;
  entryId: Uuid;
  setId: Uuid;
  side: SideName | null;
  ended: readonly SavedRest[];
  upNext: SideName | null;
  single?: boolean | undefined;
}

/** The rests a log ended, for when you undo it. */
export const endedRests = (before: SavedRests, after: SavedRests) =>
  before.rests.filter((r) => !after.rests.includes(r));

/**
 * The rests once you undo a log: without the one it started, and with the ones it ended that still
 * run. Those stay away when they can't be there together with a rest you started since.
 */
export function restsAfterUndo(
  saved: SavedRests,
  log: LastLog,
  nowMs: number,
): SavedRests {
  const left = endRests(saved, log.setId, nowMs, log.side);
  const back = log.ended.filter(
    (r) =>
      nowMs < r.timer.endsAt &&
      left.rests.every(
        (l) =>
          l.side !== null &&
          r.side !== null &&
          l.side !== r.side &&
          l.entryId === r.entryId,
      ),
  );
  if (back.length === 0) return left;
  return {
    ...left,
    rests: [...back, ...left.rests],
    upNext: log.upNext,
    single: left.rests.length > 0 ? left.single : log.single,
  };
}

/** The rests a set started belong to another one now. */
export function passRests(
  saved: SavedRests,
  setId: Uuid,
  to: Uuid,
): SavedRests {
  return saved.rests.some((r) => r.setId === setId)
    ? {
        ...saved,
        rests: saved.rests.map((r) =>
          r.setId === setId ? { ...r, setId: to } : r,
        ),
      }
    : saved;
}

/** The rests once you turn to this side of an exercise. Another exercise's stay as they are. */
export function turnTo(
  saved: SavedRests,
  entryId: Uuid,
  side: SideName,
): SavedRests {
  return saved.upNext !== side &&
    saved.rests.some((r) => r.side !== null && r.entryId === entryId)
    ? { ...saved, upNext: side }
    : saved;
}

/**
 * The rests once the deck has a split set, or one that isn't. A split one, of any exercise, brings
 * back the hidden rest, unless that ended in the meantime.
 */
export function showSides(
  saved: SavedRests,
  split: boolean,
  nowMs: number,
): SavedRests {
  if (split === !saved.single || saved.rests.length === 0) return saved;
  if (!split) return { ...saved, single: true };
  const { main } = splitRests(saved);
  return {
    rests: saved.rests.filter((r) => r === main || nowMs < r.timer.endsAt),
    upNext: saved.upNext,
  };
}

/** A rest is forgotten this long after it ended, in the app and on the lock screen. STALE_MS in Rest.kt must match. */
const REST_STALE_MS = 30 * 60 * 1000;

/** The rests without any that ended too long ago. */
export function freshRests(saved: SavedRests, nowMs: number): SavedRests {
  const rests = saved.rests.filter((r) => nowMs < staleAt(r));
  return rests.length === saved.rests.length ? saved : { ...saved, rests };
}

export const staleAt = ({ timer }: SavedRest) => timer.endsAt + REST_STALE_MS;

// On this phone only, like the direction. It holds end times, so it's right however long the app was closed.
const KEY = "rest";
const LAST_LOG_KEY = "lastLog";

/** Runs reads and writes one at a time, so a slow write can't land after a newer one and a read sees the last write. */
export const makeQueue = () => {
  let last: Promise<unknown> = Promise.resolve();
  return <T>(run: () => Promise<T>): Promise<T> => {
    const next = last.then(run);
    last = next.catch(() => {});
    return next;
  };
};

/** Queues a read or write of the key-value store behind the ones before it. */
export const inOrder = makeQueue();

export const saveRests = (saved: SavedRests): Promise<unknown> =>
  inOrder(() =>
    saved.rests.length > 0
      ? Storage.setItem(KEY, JSON.stringify(saved))
      : Storage.removeItem(KEY),
  );

/**
 * The saved rests after `changes`, without any that was over long ago or can't be read. A "+1 min"
 * can bring back a rest that would be too old without it.
 */
export const loadRests = (
  nowMs = Date.now(),
  changes: readonly RestEdit[] = [],
): Promise<SavedRests> =>
  inOrder(async () => {
    const saved = changes.reduce(
      applyRestChange,
      parseRests(await Storage.getItem(KEY)),
    );
    return freshRests(saved, nowMs);
  });

export const saveLastLog = (log: LastLog | null): Promise<unknown> =>
  inOrder(() =>
    log
      ? Storage.setItem(LAST_LOG_KEY, JSON.stringify(log))
      : Storage.removeItem(LAST_LOG_KEY),
  );

/** Null when there's none, or it can't be read. */
export const loadLastLog = (): Promise<LastLog | null> =>
  inOrder(async () => {
    const log: Partial<LastLog> | null = JSON.parse(
      (await Storage.getItem(LAST_LOG_KEY)) ?? "null",
    );
    const { workoutId, entryId, setId } = log ?? {};
    if (!log || !workoutId || !entryId || !setId) return null;
    const ended = Array.isArray(log.ended) ? log.ended : [];
    return {
      workoutId,
      entryId,
      setId,
      side: parseSide(log.side),
      ended: ended.map(parseRest).filter((r) => r !== null),
      upNext: parseSide(log.upNext),
      single: log.single === true || undefined,
    };
  }).catch(() => null);

const parseSide = (side: unknown): SideName | null =>
  side === "left" || side === "right" ? side : null;

function parseRests(json: string | null): SavedRests {
  let value: (Partial<SavedRests> & Partial<SavedRest>) | null;
  try {
    value = JSON.parse(json ?? "null");
  } catch {
    return NO_RESTS;
  }
  // A version without sides saved one rest on its own.
  const list = Array.isArray(value?.rests) ? value.rests : [value];
  return {
    rests: list.map(parseRest).filter((r) => r !== null),
    upNext: parseSide(value?.upNext),
    single: value?.single === true || undefined,
  };
}

function parseRest(value: Partial<SavedRest> | null): SavedRest | null {
  const { workoutId, entryId, setId, side, timer, label } = value ?? {};
  if (typeof workoutId !== "string" || !timer) return null;
  const { startedAt, endsAt, readyMs } = timer;
  if (![startedAt, endsAt, readyMs].every(Number.isFinite)) return null;
  return {
    workoutId,
    entryId: typeof entryId === "string" ? entryId : null,
    setId: typeof setId === "string" ? setId : null,
    side: parseSide(side),
    timer: { startedAt, endsAt, readyMs },
    ...(typeof label === "string" && { label }),
  };
}

interface RestEdit {
  side: SideName | null;
  startedAt: number;
  knownEnds: number[];
  endsAt: number | null;
}

/** The rests after Skip or Done (null) or "+1 min" on a notification. The same ones if the change is about another rest. */
export function applyRestChange(
  saved: SavedRests,
  { side, startedAt, knownEnds, endsAt }: RestEdit,
): SavedRests {
  const about = (r: SavedRest) =>
    // The one that shows alone has the notification of an even set, whatever its side.
    (r.side === side || (saved.single && side === null)) &&
    r.timer.startedAt === startedAt &&
    knownEnds.includes(r.timer.endsAt);
  if (!saved.rests.some(about)) return saved;
  return {
    ...saved,
    rests:
      endsAt === null
        ? saved.rests.filter((r) => !saved.single && !about(r))
        : saved.rests.map((r) =>
            about(r) ? { ...r, timer: { ...r.timer, endsAt } } : r,
          ),
  };
}
