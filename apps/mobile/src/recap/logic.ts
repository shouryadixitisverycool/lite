// Pure rules for the recap screens. Free of React Native so vitest runs them in Node.
import {
  formatWeight,
  type GroupRecap,
  gramsToUnit,
  type Recap,
  type RecapPeriod,
  type SqlDatabase,
  type WeightUnit,
} from "@lite/core";
import { durationLabel, namesLabel } from "../friends/logic";
import { groupDigits, localDateKey } from "../friends/stats";
import { compactVolume, MONTHS_LONG, MONTHS_SHORT } from "../history/logic";

/**
 * The header's title until the read says which month it is. Not "": once
 * Android's header has had an empty title, it puts every later one 12 dp too
 * far left (`isTitleEmpty` in react-native-screens never goes back to false).
 */
export const BLANK_TITLE = "\u00a0";

/** The server's clock, which core uses for recaps, so a label names the same month and year. */
export async function serverNow(
  db: SqlDatabase,
  nowMs: number,
): Promise<number> {
  const meta = await db.get<{ ms: number }>(
    "SELECT server_clock_offset_ms AS ms FROM sync_meta WHERE id = 1",
  );
  return nowMs + (meta?.ms ?? 0);
}

type MonthPeriod = Extract<RecapPeriod, { kind: "month" }>;

export const currentMonth = (nowMs: number): MonthPeriod => {
  const d = new Date(nowMs);
  return { kind: "month", year: d.getFullYear(), month: d.getMonth() + 1 };
};

/**
 * The period a link names, or this month when it names none or a bad one. Next
 * year is allowed: Home names the month by the server's clock, which can be
 * ahead of the phone's. A month that hasn't started reads as empty.
 */
export function periodFromParams(
  params: { year?: string; month?: string },
  nowMs: number,
): RecapPeriod {
  const thisYear = new Date(nowMs).getFullYear();
  const year = Number(params.year);
  const month = Number(params.month);
  if (!Number.isInteger(year) || year < 1970 || year > thisYear + 1)
    return currentMonth(nowMs);
  if (params.month === undefined) return { kind: "year", year };
  if (!Number.isInteger(month) || month < 1 || month > 12)
    return currentMonth(nowMs);
  return { kind: "month", year, month };
}

/** The period `by` steps away: the month after December is January of the next year. */
export function shiftPeriod(period: RecapPeriod, by: number): RecapPeriod {
  if (period.kind === "year") return { kind: "year", year: period.year + by };
  const d = new Date(period.year, period.month - 1 + by, 1);
  return { kind: "month", year: d.getFullYear(), month: d.getMonth() + 1 };
}

/** Core has nothing to compare with before your first workout, or in a month that hasn't started. */
export const hasEarlier = ({
  previous,
  status,
}: Pick<Recap, "previous" | "status">): boolean =>
  previous !== null || status === "upcoming";

/** "December", "December 2025" for another year, or "2026". */
export function periodName(
  period: RecapPeriod,
  nowMs: number,
  names: readonly string[] = MONTHS_LONG,
): string {
  if (period.kind === "year") return String(period.year);
  const month = names[period.month - 1] ?? "";
  return period.year === new Date(nowMs).getFullYear()
    ? month
    : `${month} ${period.year}`;
}

/** "December so far" while it lasts. "December" before and after. */
export const recapTitle = (
  { period, status }: Pick<Recap, "period" | "status">,
  nowMs: number,
): string =>
  `${periodName(period, nowMs)}${status === "partial" ? " so far" : ""}`;

/** "December, all of you". Another year's month is short, so it fits the header. */
export const groupTitle = (period: RecapPeriod, nowMs: number): string =>
  `${periodName(
    period,
    nowMs,
    period.year === new Date(nowMs).getFullYear() ? MONTHS_LONG : MONTHS_SHORT,
  )}, all of you`;

/** "9 h 40 min". Whole hours from 100 on, where the minutes say nothing. */
export function recapTime(ms: number): string {
  const hours = ms / 3_600_000;
  return hours >= 100
    ? `${groupDigits(hours)} h`
    : (durationLabel(ms) ?? "0 min");
}

const moreOrFewer = (delta: number): string =>
  delta === 0
    ? "same"
    : `${groupDigits(Math.abs(delta))} ${delta > 0 ? "more" : "fewer"}`;

export interface RecapStat {
  value: string;
  label: string;
}

/** The four numbers of a recap, each with its change when there is something to compare with. */
export function recapStats(
  { totals, previous }: Pick<Recap, "totals" | "previous">,
  unit: WeightUnit,
): RecapStat[] {
  const change = previous?.change;
  const more = (delta: number) => (delta > 0 ? "more" : "less");
  const count = (n: number, one: string, delta: number | undefined) => ({
    value: groupDigits(n),
    label: [
      n === 1 ? one : `${one}s`,
      delta !== undefined && moreOrFewer(delta),
    ]
      .filter(Boolean)
      .join(", "),
  });

  let time = "trained";
  if (change) {
    const { delta } = change.durationMs;
    time =
      Math.abs(delta) < 60_000
        ? "about the same time"
        : `${recapTime(Math.abs(delta))} ${more(delta)}`;
  }
  let volume = "lifted";
  if (change) {
    const { delta, percent } = change.volumeG;
    const shown = percent === null ? null : Math.round(Math.abs(percent));
    if (delta === 0 || shown === 0) volume = "about the same weight";
    // From nothing, or next to nothing, a percentage doesn't say much.
    else if (shown === null || shown >= 1000)
      volume = `${compactVolume(Math.abs(delta), unit)} ${more(delta)}`;
    else volume = `${shown}% ${more(delta)}`;
  }
  return [
    count(totals.workouts, "workout", change?.workouts.delta),
    { value: recapTime(totals.durationMs), label: time },
    { value: compactVolume(totals.volumeG, unit), label: volume },
    count(totals.records, "record", change?.records.delta),
  ];
}

/** "Compared with 1 to 23 November", or just "November" once the period is over. */
export function comparedWith(
  { previous, status }: Pick<Recap, "previous" | "status">,
  nowMs: number,
): string | null {
  if (!previous) return null;
  const { period } = previous;
  if (status === "complete")
    return `Compared with ${periodName(period, nowMs)}`;
  // `endMs` is where it was cut, so midnight belongs to the day before, except on the first day.
  const { startMs, endMs } = previous;
  const last = new Date(endMs === startMs ? startMs : endMs - 1);
  const month = MONTHS_LONG[last.getMonth()] ?? "";
  if (period.kind === "year") {
    const first = last.getMonth() === 0 && last.getDate() === 1;
    return `Compared with 1 January${first ? "" : ` to ${last.getDate()} ${month}`} ${period.year}`;
  }
  const days = last.getDate() === 1 ? "1" : `1 to ${last.getDate()}`;
  return `Compared with ${days} ${periodName(period, nowMs)}`;
}

export interface MonthDay {
  day: number;
  trained: boolean;
}

/** Monday-first weeks of a month, null for the days before the 1st and after the last. */
export function monthWeeks(
  year: number,
  month: number,
  trainedDays: readonly string[],
): (MonthDay | null)[][] {
  const trained = new Set(trainedDays);
  const lead = (new Date(year, month - 1, 1).getDay() + 6) % 7;
  const days = new Date(year, month, 0).getDate();
  const weeks: (MonthDay | null)[][] = [];
  for (let i = 0; i < Math.ceil((lead + days) / 7) * 7; i++) {
    if (i % 7 === 0) weeks.push([]);
    const day = i - lead + 1;
    const date = localDateKey(new Date(year, month - 1, day).getTime());
    weeks
      .at(-1)
      ?.push(
        day < 1 || day > days ? null : { day, trained: trained.has(date) },
      );
  }
  return weeks;
}

/** How many days were trained in each month, January first. */
export function daysPerMonth(trainedDays: readonly string[]): number[] {
  const counts = Array.from({ length: 12 }, () => 0);
  for (const date of trainedDays) {
    const i = Number(date.slice(5, 7)) - 1;
    counts[i] = (counts[i] ?? 0) + 1;
  }
  return counts;
}

/** "120 kg × 5". */
export const liftLabel = (
  { weightG, reps }: { weightG: number; reps: number },
  unit: WeightUnit,
): string => `${formatWeight(weightG, unit)} × ${reps}`;

const COUNT_WORDS = [
  "two",
  "three",
  "four",
  "five",
  "six",
  "seven",
  "eight",
  "nine",
  "ten",
];

/** "workouts between the four of you, on 19 days". */
export function groupSummary(recap: GroupRecap): string {
  const people = recap.members.length;
  const days = new Set(recap.members.flatMap((m) => m.recap.trainedDays)).size;
  return `${recap.totals.workouts === 1 ? "workout" : "workouts"} between the ${
    COUNT_WORDS[people - 2] ?? people
  } of you, on ${days} ${days === 1 ? "day" : "days"}`;
}

const MOST_OF = [
  ["volumeG", "Weight lifted"],
  ["durationMs", "Time"],
  ["records", "Records"],
  ["exerciseCount", "Different exercises"],
] as const;

/** Who had the most of each thing. Ones nobody scored on are left out. */
export function mostOf(
  recap: GroupRecap,
  selfId: string,
  unit: WeightUnit,
): { label: string; who: string; value: string }[] {
  const names = new Map(
    recap.members.map(({ owner }) => [
      owner.userId,
      owner.userId === selfId ? "You" : owner.displayName,
    ]),
  );
  return MOST_OF.flatMap(([kind, label]) => {
    const top = recap.highlights.find((h) => h.kind === kind);
    // Volume can round to nothing.
    if (!top || (kind === "volumeG" && gramsToUnit(top.value, unit) < 1))
      return [];
    return [
      {
        label,
        who:
          top.ownerIds.length > 2
            ? `${top.ownerIds.length} of you`
            : namesLabel(top.ownerIds.map((id) => names.get(id) ?? "Someone")),
        value:
          kind === "volumeG"
            ? compactVolume(top.value, unit)
            : kind === "durationMs"
              ? recapTime(top.value)
              : groupDigits(top.value),
      },
    ];
  });
}
