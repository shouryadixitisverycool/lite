/**
 * Hevy timestamps to UTC. Hevy writes local wall-clock time without an
 * offset (to be checked against a real export), so the importer reads it in
 * the phone's IANA time zone. Uses `Intl.DateTimeFormat`, which Node and
 * Hermes both ship, and no Date parsing of free-form strings.
 */

const MONTHS: ReadonlyMap<string, number> = new Map([
  ["jan", 1],
  ["feb", 2],
  ["mar", 3],
  ["apr", 4],
  ["may", 5],
  ["jun", 6],
  ["jul", 7],
  ["aug", 8],
  ["sep", 9],
  ["sept", 9],
  ["oct", 10],
  ["nov", 11],
  ["dec", 12],
]);

// 2024-01-15 07:30, 2024-01-15T07:30:05, 2024-01-15 07:30:05.250Z, 2024-01-15T07:30:05+01:00
const ISO_RE =
  /^(\d{4})-(\d{2})-(\d{2})[T ](\d{1,2}):(\d{2})(?::(\d{2})(?:[.,](\d{1,9}))?)?\s*(Z|[+-]\d{2}:?\d{2})?$/i;
// Hevy's own format: "15 Jan 2024, 07:30" (also without the comma, and with seconds)
const HEVY_RE =
  /^(\d{1,2}) ([A-Za-z]{3,4}) (\d{4}),? (\d{1,2}):(\d{2})(?::(\d{2}))?$/;

interface WallTime {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
  ms: number;
  /** Minutes east of UTC when the string carried an offset, else `null`. */
  offsetMinutes: number | null;
}

function parseWallTime(raw: string): WallTime | null {
  const s = raw.trim();
  let m = ISO_RE.exec(s);
  if (m) {
    const fraction = m[7] ?? "";
    let offsetMinutes: number | null = null;
    const zone = m[8];
    if (zone !== undefined) {
      if (zone === "Z" || zone === "z") {
        offsetMinutes = 0;
      } else {
        const digits = zone.slice(1).replace(":", "");
        const hours = Number(digits.slice(0, 2));
        const minutes = Number(digits.slice(2, 4));
        if (hours > 23 || minutes > 59) return null;
        offsetMinutes = (zone[0] === "-" ? -1 : 1) * (hours * 60 + minutes);
      }
    }
    return {
      year: Number(m[1]),
      month: Number(m[2]),
      day: Number(m[3]),
      hour: Number(m[4]),
      minute: Number(m[5]),
      second: Number(m[6] ?? "0"),
      ms: fraction === "" ? 0 : Math.floor(Number(`0.${fraction}`) * 1000),
      offsetMinutes,
    };
  }
  m = HEVY_RE.exec(s);
  if (m) {
    const month = MONTHS.get((m[2] ?? "").toLowerCase());
    if (month === undefined) return null;
    return {
      year: Number(m[3]),
      month,
      day: Number(m[1]),
      hour: Number(m[4]),
      minute: Number(m[5]),
      second: Number(m[6] ?? "0"),
      ms: 0,
      offsetMinutes: null,
    };
  }
  return null;
}

/** Milliseconds of the wall time as if it were UTC, or null if a field is out of range. */
function wallTimeAsUtcMs(w: WallTime): number | null {
  if (
    w.year < 1970 ||
    w.month < 1 ||
    w.month > 12 ||
    w.day < 1 ||
    w.hour > 23 ||
    w.minute > 59 ||
    w.second > 59
  ) {
    return null;
  }
  const ms = Date.UTC(
    w.year,
    w.month - 1,
    w.day,
    w.hour,
    w.minute,
    w.second,
    w.ms,
  );
  // Date.UTC rolls 31 Feb over into March. Reject it instead.
  if (new Date(ms).getUTCDate() !== w.day) return null;
  return ms;
}

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatterFor(timeZone: string): Intl.DateTimeFormat {
  let f = formatters.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
      second: "numeric",
    });
    formatters.set(timeZone, f);
  }
  return f;
}

/** Throws a RangeError if `timeZone` isn't an IANA zone this runtime knows. */
export function assertTimeZone(timeZone: string): void {
  formatterFor(timeZone);
}

/** The zone's offset from UTC at `utcMs`, in ms (positive east of UTC). Whole seconds only. */
function zoneOffsetMs(timeZone: string, utcMs: number): number {
  const parts = formatterFor(timeZone).formatToParts(new Date(utcMs));
  const get = (type: Intl.DateTimeFormatPartTypes): number => {
    const part = parts.find((p) => p.type === type);
    return part ? Number(part.value) : 0;
  };
  const hour = get("hour") % 24;
  const asUtc = Date.UTC(
    get("year"),
    get("month") - 1,
    get("day"),
    hour,
    get("minute"),
    get("second"),
  );
  const flooredUtc = utcMs - (((utcMs % 1000) + 1000) % 1000);
  return asUtc - flooredUtc;
}

const DAY_MS = 86_400_000;

/**
 * Which of two instants to use for a wall time that happens twice (the hour
 * after clocks go back).
 */
export type FoldChoice = "first" | "second";

/**
 * Converts a wall-clock time in `timeZone` to UTC ms.
 *
 * - A time that happens twice (the hour after clocks go back) resolves to
 *   the first one, or the second with `fold: "second"`.
 * - A time that never happens (the hour skipped when clocks go forward) uses
 *   the offset from before the change, which lands after the gap: 02:30 on a
 *   spring-forward night becomes 03:30.
 */
export function zonedWallTimeToUtcMs(
  wallAsUtcMs: number,
  timeZone: string,
  fold: FoldChoice = "first",
): number {
  const before = zoneOffsetMs(timeZone, wallAsUtcMs - DAY_MS);
  const after = zoneOffsetMs(timeZone, wallAsUtcMs + DAY_MS);
  const candidates: number[] = [];
  for (const offset of before === after ? [before] : [before, after]) {
    const utc = wallAsUtcMs - offset;
    if (zoneOffsetMs(timeZone, utc) === offset) candidates.push(utc);
  }
  if (candidates.length === 0) {
    return wallAsUtcMs - before;
  }
  return fold === "first" ? Math.min(...candidates) : Math.max(...candidates);
}

/**
 * Parses a Hevy `start_time` or `end_time` to UTC ms, or `null` if it
 * doesn't parse. Strings with an explicit offset (`Z`, `+01:00`) use it;
 * everything else is local time in `timeZone`.
 */
export function parseHevyTimestamp(
  raw: string,
  timeZone: string,
  fold: FoldChoice = "first",
): number | null {
  const wall = parseWallTime(raw);
  if (!wall) return null;
  const asUtc = wallTimeAsUtcMs(wall);
  if (asUtc === null) return null;
  const utc =
    wall.offsetMinutes !== null
      ? asUtc - wall.offsetMinutes * 60_000
      : zonedWallTimeToUtcMs(asUtc, timeZone, fold);
  // Keep the year at four digits so the RFC 3339 string stays valid.
  if (utc < 0 || utc >= Date.UTC(10000, 0, 1)) return null;
  return utc;
}

/** RFC 3339 UTC with milliseconds, the wire timestamp format. */
export function toWireTimestamp(utcMs: number): string {
  return new Date(utcMs).toISOString();
}
