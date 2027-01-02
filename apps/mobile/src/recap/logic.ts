// Pure rules for the recap screens. Free of React Native so vitest runs them in Node.
import {
  formatWeight,
  type GroupRecap,
  gramsToUnit,
  MUSCLES,
  muscleLabel,
  type Recap,
  type RecapPeriod,
  type SqlDatabase,
  type Uuid,
  type WeightUnit,
} from "@lite/core";
import { durationLabel } from "../friends/logic";
import { countLabel, groupDigits, localDateKey } from "../friends/stats";
import { compactVolume, MONTHS_LONG, MONTHS_SHORT } from "../history/logic";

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

export type MonthPeriod = Extract<RecapPeriod, { kind: "month" }>;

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

/** The month to show for a period. For a year that's this month, or its December. */
export function monthIn(period: RecapPeriod, nowMs: number): MonthPeriod {
  if (period.kind === "month") return period;
  const now = currentMonth(nowMs);
  return period.year === now.year
    ? now
    : { kind: "month", year: period.year, month: 12 };
}

/** The period `by` steps away: the month after December is January of the next year. */
export function shiftPeriod(period: RecapPeriod, by: number): RecapPeriod {
  if (period.kind === "year") return { kind: "year", year: period.year + by };
  const d = new Date(period.year, period.month - 1 + by, 1);
  return { kind: "month", year: d.getFullYear(), month: d.getMonth() + 1 };
}

/** Tells one month or year from another. */
export const periodKey = (period: RecapPeriod): string =>
  period.kind === "year" ? `${period.year}` : `${period.year}-${period.month}`;

/** Core has nothing to compare with before your first workout, or in a month that hasn't started. */
export const hasEarlier = ({
  previous,
  status,
}: Pick<Recap, "previous" | "status">): boolean =>
  previous !== null || status === "upcoming";

/** Whether there's a month or year on that side. With friends, as far back as anyone's first workout. */
export function canStep(recap: Recap | GroupRecap, by: 1 | -1): boolean {
  if (by === 1) return recap.status === "complete";
  return "members" in recap
    ? recap.members.some((m) => hasEarlier(m.recap))
    : hasEarlier(recap);
}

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

/** A period with nothing in it. "Yet" only while it can still change. */
export const nothingIn = ({ status }: Pick<Recap, "status">): string =>
  status === "complete" ? "No workouts" : "No workouts yet";

/** Each muscle against the one worked most, so the body shows where the sets went. */
export function heatOfRecap(recap: Pick<Recap, "muscles">): number[] {
  const sets = new Map(recap.muscles.map((m) => [m.muscle, m.sets]));
  const most = Math.max(1, ...sets.values());
  return MUSCLES.map((m) => {
    const n = sets.get(m) ?? 0;
    return n === 0 ? 0 : 0.12 + 0.8 * (n / most) ** 2;
  });
}

/** One muscle lit, and the rest not. */
export const onlyMuscle = (muscle: string): number[] =>
  MUSCLES.map((m) => (m === muscle ? 0.95 : 0));

const DAY = 86_400_000;

/**
 * One line against the period before, and only when that says something: ten days
 * in, or a quarter of the year, with a few workouts on both sides.
 */
export function compareLine(recap: Recap, nowMs: number): string | null {
  const { previous, status, totals, period } = recap;
  if (recap.isFirst)
    return period.kind === "year" ? "Your first year" : "Your first month";
  const days = (Math.min(nowMs, recap.endMs) - recap.startMs) / DAY;
  if (
    !previous ||
    days < (period.kind === "year" ? 90 : 10) ||
    totals.workouts < 3 ||
    previous.totals.workouts < 3
  )
    return null;
  const name =
    previous.period.kind === "year"
      ? String(previous.period.year)
      : (MONTHS_LONG[previous.period.month - 1] ?? "");
  // Until it's over, it faces the same days of the one before.
  const last = new Date(previous.endMs - 1);
  const before =
    status === "complete"
      ? `in ${name}`
      : previous.period.kind === "year"
        ? `by ${last.getDate()} ${MONTHS_LONG[last.getMonth()]} ${name}`
        : `by ${last.getDate()} ${name}`;
  const { delta } = previous.change.workouts;
  if (delta === 0) return `As many as ${before}`;
  return `${groupDigits(Math.abs(delta))} ${delta > 0 ? "more" : "fewer"} than ${before}`;
}

export const volumeWords = (g: number, unit: WeightUnit) =>
  gramsToUnit(g, unit) < 1 ? null : compactVolume(g, unit);

/** What goes beside the workouts. What's 0 isn't there. */
export function totalsOf(
  recap: { totals: Recap["totals"] },
  unit: WeightUnit,
): { value: string; label: string }[] {
  const { durationMs, volumeG, records } = recap.totals;
  const volume = volumeWords(volumeG, unit);
  return [
    ...(durationMs >= 60_000
      ? [{ value: recapTime(durationMs), label: "trained" }]
      : []),
    ...(volume ? [{ value: volume, label: "lifted" }] : []),
    ...(records > 0
      ? [
          {
            value: groupDigits(records),
            label: records === 1 ? "record" : "records",
          },
        ]
      : []),
  ];
}

export interface Best {
  /** "Most into chest". */
  title: string;
  /** "42% of their sets". */
  detail: string;
}

/**
 * One good thing for everyone, and not the same one twice. What you have the
 * most of comes first. Whoever leads in nothing gets what they spent more of
 * their sets on than the others did, so a short month has one too.
 */
export function bestThings(
  group: GroupRecap,
  unit: WeightUnit,
): Map<Uuid, Best> {
  const out = new Map<Uuid, Best>();
  const people = group.members.filter((m) => m.recap.totals.workouts > 0);
  const two = people.length === 2;
  const shared = new Set(group.sharedDays);
  const most = two ? "More" : "Most";
  const liftWords = (r: Recap) => {
    const lift = r.bestLifts[0];
    if (!lift) return "";
    // Core has only lifts with weight here.
    const set = `${formatWeight(lift.weightG, unit)} × ${lift.reps}`;
    return lift.exerciseName ? `${set}, ${lift.exerciseName}` : set;
  };
  const kinds: {
    of: (r: Recap) => number;
    title: string;
    detail: (n: number, r: Recap) => string;
  }[] = [
    {
      // Best lifts come in this order, so the first one is the strongest.
      of: (r) => r.bestLifts[0]?.oneRmG ?? 0,
      title: two ? "Stronger lift" : "Strongest lift",
      detail: (_n, r) => liftWords(r),
    },
    {
      of: (r) => r.totals.workouts,
      title: `${most} workouts`,
      detail: (n) => countLabel(n, "workout"),
    },
    {
      of: (r) => {
        const each = r.totals.durationMs / Math.max(1, r.totals.workouts);
        return each < 60_000 ? 0 : each;
      },
      title: two ? "Longer workouts" : "Longest workouts",
      detail: (n) => `${recapTime(n)} each`,
    },
    {
      of: (r) => (volumeWords(r.totals.volumeG, unit) ? r.totals.volumeG : 0),
      title: `${most} weight lifted`,
      detail: (n) => compactVolume(n, unit),
    },
    {
      of: (r) => r.totals.records,
      title: `${most} records`,
      detail: (n) => countLabel(n, "record"),
    },
    {
      of: (r) => r.exerciseCount,
      title: two ? "More kinds of lifts" : "Most kinds of lifts",
      detail: (n) => countLabel(n, "exercise"),
    },
  ];
  // With nobody to compare with, there's no most.
  const left = new Set(people.length > 1 ? kinds : []);
  const wins = (who: Recap) =>
    [...left].filter((k) => {
      const n = k.of(who);
      return n > 0 && people.every((m) => m.recap === who || k.of(m.recap) < n);
    });
  // Whoever can choose from the least goes first.
  const order = [...people].sort(
    (a, b) => wins(a.recap).length - wins(b.recap).length,
  );
  for (const { owner, recap } of order) {
    const kind = wins(recap)[0];
    if (kind) {
      left.delete(kind);
      out.set(owner.userId, {
        title: kind.title,
        detail: kind.detail(kind.of(recap), recap),
      });
    }
  }
  const taken = new Set<string>();
  // Of all their sets. Core's share is of the sets that have a muscle.
  const share = (r: Recap, muscle: string) =>
    Math.min(
      1,
      (r.muscles.find((m) => m.muscle === muscle)?.sets ?? 0) /
        Math.max(1, r.totals.sets),
    );
  let company = false;
  for (const { owner, recap } of order) {
    if (out.has(owner.userId)) continue;
    const into = recap.muscles
      .filter((m) => !taken.has(m.muscle))
      .map((m) => ({
        ...m,
        over:
          share(recap, m.muscle) -
          Math.max(
            0,
            ...people
              .filter((p) => p.recap !== recap)
              .map((p) => share(p.recap, m.muscle)),
          ),
      }))
      .sort((a, b) => b.over - a.over)[0];
    const days = recap.trainedDays.filter((d) => shared.has(d)).length;
    if (
      people.length > 1 &&
      into &&
      into.over > 0 &&
      share(recap, into.muscle) >= 0.01
    ) {
      taken.add(into.muscle);
      out.set(owner.userId, {
        title: `${most} into ${muscleLabel(into.muscle).toLowerCase()}`,
        detail: `${Math.round(share(recap, into.muscle) * 100)}% of their sets`,
      });
    } else if (days > 0 && !company) {
      company = true;
      out.set(owner.userId, {
        title: "In good company",
        detail: `${countLabel(days, "day")} with someone else`,
      });
    } else {
      const lift = recap.bestLifts[0];
      out.set(owner.userId, {
        title: lift
          ? "Best lift"
          : countLabel(recap.totals.workouts, "workout"),
        detail: lift
          ? liftWords(recap)
          : recap.totals.durationMs < 60_000
            ? ""
            : `${recapTime(recap.totals.durationMs)} trained`,
      });
    }
  }
  return out;
}

export const nameOf = (
  { owner }: GroupRecap["members"][number],
  selfId: Uuid,
) => (owner.userId === selfId ? "You" : owner.displayName);

export const daysOf = (group: GroupRecap) =>
  new Set(group.members.flatMap((m) => m.recap.trainedDays)).size;

/** "Together, on 24 days, two or more of you on 9". Only "On 2 days" when one of you trained. */
export function togetherLine(group: GroupRecap): string {
  const days = daysOf(group);
  const both = group.sharedDays.length;
  const trained = group.members.filter((m) => m.recap.totals.workouts > 0);
  if (trained.length < 2) return `On ${countLabel(days, "day")}`;
  const on = `Together, on ${countLabel(days, "day")}`;
  if (both === 0) return on;
  if (days === 1) return "Together, on the same day";
  return group.members.length === 2
    ? `${on}, both of you on ${both}`
    : `${on}, two or more of you on ${both}`;
}
