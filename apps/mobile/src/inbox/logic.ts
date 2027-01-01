// What a notification says. Free of React Native so vitest runs it in Node.
import type { InboxItem, Uuid, WeightUnit } from "@lite/core";
import type { Href } from "expo-router";
import {
  type LoggedSet,
  namesLabel,
  setValueLabel,
  spokenSetValue,
  whenLabel,
} from "../friends/logic";
import { periodName } from "../recap/logic";

export interface InboxLine {
  /** Everyone in it, the latest first. Empty when it's about you alone. */
  who: { id: Uuid; name: string }[];
  /** What happened. It follows the names, if there are any. */
  what: string;
  /** What they wrote, the lift, or which workout. */
  detail: string | null;
  /** `detail` for a screen reader. */
  spoken: string | null;
  emojis: string[];
  href: Href;
}

const person = (id: Uuid, name: string | null) => ({
  id,
  name: name?.trim() || "Someone",
});

function unique(people: InboxLine["who"]): InboxLine["who"] {
  return [...new Map(people.map((p) => [p.id, p])).values()];
}

// "8 kg × 9" stays on one line. The two sides of a set may still break apart.
const setText = (set: LoggedSet, unit: WeightUnit) =>
  setValueLabel(set, unit).replace(/([^,]) /g, "$1\u00a0");

/** All the names if they're short, so two lines still have room for what they did. */
export function shortNames(names: readonly string[]): string {
  const all = namesLabel(names);
  const others = names.length - 1;
  if (others < 1 || all.length <= 24) return all;
  return `${names[0]} and ${others} ${others === 1 ? "other" : "others"}`;
}

const joined = (parts: (string | null | undefined)[]) =>
  parts.filter(Boolean).join(", ") || null;

export function inboxLine(
  item: InboxItem,
  unit: WeightUnit,
  /** Server time, like the items' own. */
  nowMs: number,
): InboxLine {
  if (item.kind === "joined")
    return {
      who: [person(item.userId, item.displayName)],
      what: "accepted your invite",
      detail: null,
      spoken: null,
      emojis: [],
      href: { pathname: "/friend/[userId]", params: { userId: item.userId } },
    };
  if (item.kind === "month") {
    const { year, month } = item;
    return {
      who: [],
      what: `Your ${periodName({ kind: "month", year, month }, nowMs)}`,
      detail: null,
      spoken: null,
      emojis: [],
      href: { pathname: "/recap", params: { year, month } },
    };
  }
  const title = item.workoutTitle.trim() || "Workout";
  const day = whenLabel(Date.parse(item.workoutStartedAt), nowMs);
  const lifted = (
    of: { exerciseName: string | null; set: LoggedSet },
    value: typeof setText,
  ) => `${of.exerciseName ?? "Unknown exercise"} ${value(of.set, unit)}`;
  const params = { id: item.workoutId };
  const mine: Href = { pathname: "/history/[id]", params };
  const theirs: Href = { pathname: "/friend-workout/[id]", params };
  switch (item.kind) {
    case "yourPr":
      return {
        who: [],
        what: `${item.prCount} ${item.prCount === 1 ? "PR" : "PRs"} in ${title}`,
        detail: day,
        spoken: day,
        emojis: [],
        href: mine,
      };
    case "friendPr":
      return {
        who: [person(item.userId, item.displayName)],
        what: "hit a PR",
        detail: lifted(item, setText),
        spoken: lifted(item, spokenSetValue),
        emojis: [],
        href: theirs,
      };
    case "answer":
      return {
        who: unique(
          item.comments.map((c) => person(c.authorId, c.displayName)),
        ),
        what: `answered on ${title}`,
        detail: item.comments[0]?.text ?? null,
        spoken: item.comments[0]?.text ?? null,
        emojis: [],
        href: theirs,
      };
    case "cheer": {
      const reactions = item.activity.flatMap((a) =>
        a.kind === "reaction" ? [a] : [],
      );
      const comments = item.activity.flatMap((a) =>
        a.kind === "comment" ? [a] : [],
      );
      const only = reactions.length === 1 ? reactions[0]?.set : null;
      const detail = (value: typeof setText) =>
        comments[0]?.text ??
        joined([
          only && lifted({ exerciseName: only.exerciseName, set: only }, value),
          title,
          day,
        ]);
      return {
        who: unique(
          item.activity.map((a) => person(a.authorId, a.displayName)),
        ),
        what:
          comments.length === 0
            ? "reacted"
            : reactions.length === 0
              ? "commented"
              : "reacted and commented",
        detail: detail(setText),
        spoken: detail(spokenSetValue),
        emojis: [...new Set(reactions.map((r) => r.emoji))].slice(0, 3),
        href: mine,
      };
    }
  }
}

/**
 * Leaves out people you just removed. The server drops what they left on the
 * next sync, and until then it's still on this phone.
 */
export function withoutPeople(
  items: readonly InboxItem[],
  removed: ReadonlySet<Uuid>,
): InboxItem[] {
  if (removed.size === 0) return [...items];
  return items.flatMap((item): InboxItem[] => {
    switch (item.kind) {
      case "cheer": {
        const activity = item.activity.filter((a) => !removed.has(a.authorId));
        return activity.length > 0 ? [{ ...item, activity }] : [];
      }
      case "answer": {
        const comments = item.comments.filter((c) => !removed.has(c.authorId));
        return comments.length > 0 ? [{ ...item, comments }] : [];
      }
      case "joined":
      case "friendPr":
        return removed.has(item.userId) ? [] : [item];
      default:
        return [item];
    }
  });
}
