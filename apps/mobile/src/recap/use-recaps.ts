// What the recap pages read, and the way from one to the next.
import {
  type GroupRecap,
  type Recap,
  type RecapPeriod,
  readCustomExercises,
  readGroupRecap,
  readRecap,
  type SqlDatabase,
  type StoredCustomExercise,
  type Uuid,
} from "@lite/core";
import { useLocalSearchParams } from "expo-router";
import { useCallback, useState } from "react";
import { useAppStore } from "@/data/app-store";
import { useFocusedRead } from "@/friends/use-focused-read";
import {
  currentMonth,
  type MonthPeriod,
  monthIn,
  periodFromParams,
  serverNow,
} from "./logic";

export type PageName = "month" | "year" | "friends";

interface Common {
  /** The server's clock. */
  nowMs: number;
  friends: number;
}
export interface OwnData extends Common {
  page: "month" | "year";
  recap: Recap;
  /** The year's months, January first, and null for one you didn't train in. Empty for a month. */
  months: (Recap | null)[];
  customs: ReadonlyMap<Uuid, StoredCustomExercise>;
}
export interface FriendsData extends Common {
  page: "friends";
  recap: GroupRecap;
}
export type RecapData = OwnData | FriendsData;

export type Go = (page: PageName, period?: RecapPeriod) => void;

type At =
  | { page: "month" | "friends"; period: MonthPeriod }
  | { page: "year"; period: Extract<RecapPeriod, { kind: "year" }> };

/** The year's months, one read for each that has a workout. */
async function readMonths(
  db: SqlDatabase,
  ownerId: Uuid,
  { period, trainedDays }: Recap,
  nowMs: number,
): Promise<(Recap | null)[]> {
  const trained = new Set(trainedDays.map((day) => Number(day.slice(5, 7))));
  const months: (Recap | null)[] = [];
  for (let month = 1; month <= 12; month++)
    months.push(
      trained.has(month)
        ? await readRecap(db, {
            ownerId,
            period: { kind: "month", year: period.year, month },
            nowMs,
          })
        : null,
    );
  return months;
}

/** The page and the period are state and not routes, so Back leaves in one step. */
export function useRecaps(opens: "own" | "friends") {
  const { ownerId } = useAppStore();
  const params = useLocalSearchParams<{ year?: string; month?: string }>();
  const [at, setAt] = useState((): At => {
    const now = Date.now();
    const asked = periodFromParams(params, now);
    if (opens === "friends")
      return {
        page: "friends",
        period: asked.kind === "month" ? asked : currentMonth(now),
      };
    return asked.kind === "month"
      ? { page: "month", period: asked }
      : { page: "year", period: asked };
  });
  const read = useCallback(
    async (db: SqlDatabase, phoneMs: number): Promise<RecapData> => {
      const { page, period } = at;
      const common: Common = {
        nowMs: await serverNow(db, phoneMs),
        friends:
          (
            await db.get<{ n: number }>(
              "SELECT COUNT(*) AS n FROM owners WHERE self = 0",
            )
          )?.n ?? 0,
      };
      if (page === "friends")
        return {
          ...common,
          page,
          recap: await readGroupRecap(db, { period, nowMs: phoneMs }),
        };
      const recap = await readRecap(db, { ownerId, period, nowMs: phoneMs });
      const customs = await readCustomExercises(db, ownerId, {
        includeArchived: true,
      });
      return {
        ...common,
        page,
        recap,
        months:
          page === "year" ? await readMonths(db, ownerId, recap, phoneMs) : [],
        customs: new Map(customs.map((e) => [e.id, e])),
      };
    },
    [ownerId, at],
  );
  const { data, failure } = useFocusedRead(read, {
    errorTitle:
      at.page === "friends"
        ? "Couldn't load this month"
        : "Couldn't load your recap",
    failsOnPage: true,
  });
  const go: Go = (page, asked) => {
    const nowMs = data?.nowMs ?? Date.now();
    setAt((was) => {
      const period = asked ?? was.period;
      return page === "year"
        ? { page, period: { kind: "year", year: period.year } }
        : { page, period: monthIn(period, nowMs) };
    });
  };
  return { data, failure, go };
}
