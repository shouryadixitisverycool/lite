import type { InboxItem, StoredWorkoutSet, Uuid } from "@lite/core";
import { describe, expect, it } from "vitest";
import { inboxLine, shortNames, withoutPeople } from "./logic";

const MAYA: Uuid = "0193c8a1-0000-7000-8000-0000000000a1";
const THEO: Uuid = "0193c8a1-0000-7000-8000-0000000000a2";
const W: Uuid = "0193c8a1-0000-7000-8000-0000000000b1";
// Local times, so the tests pass in any time zone.
const NOW = new Date(2026, 11, 16, 9).getTime();
const base = { key: "k", atMs: NOW, unread: false };
const legs = {
  workoutId: W,
  workoutTitle: "Legs",
  workoutStartedAt: new Date(2026, 11, 15, 18).toISOString(),
};
const line = (item: InboxItem) => inboxLine(item, "kg", NOW);
const text = (item: InboxItem) => {
  const { who, what, detail, emojis } = line(item);
  return [who.map((p) => p.name).join("+"), what, detail, emojis.join("")];
};

type Activity = Extract<InboxItem, { kind: "cheer" }>["activity"];
let n = 0;
const left = (authorId: Uuid, displayName: string | null) => ({
  id: `0193c8a1-0000-7000-8000-${String(n++).padStart(12, "0")}`,
  authorId,
  displayName,
  ...legs,
  at: legs.workoutStartedAt,
  unread: false,
});
const reacted = (
  who: [Uuid, string | null],
  emoji: string,
  set: Extract<Activity[number], { kind: "reaction" }>["set"] = null,
): Activity[number] => ({ ...left(...who), kind: "reaction", emoji, set });
const said = (who: [Uuid, string | null], words: string): Activity[number] => ({
  ...left(...who),
  kind: "comment",
  text: words,
});
const cheer = (...activity: Activity): InboxItem => ({
  ...base,
  ...legs,
  kind: "cheer",
  activity,
});
const maya: [Uuid, string] = [MAYA, "Maya"];
const theo: [Uuid, string] = [THEO, "Theo"];
const plank = {
  id: W,
  exerciseId: "plank",
  exerciseName: "Plank",
  weightG: null,
  reps: null,
  durationS: 95,
  distanceM: null,
} as const;
const answer: InboxItem = {
  ...base,
  ...legs,
  kind: "answer",
  comments: [
    { id: "1", authorId: MAYA, displayName: "Maya", text: "Tomorrow" },
    { id: "2", authorId: THEO, displayName: null, text: "When?" },
    { id: "3", authorId: MAYA, displayName: "Maya", text: "Nice" },
  ],
};
const joined: InboxItem = {
  ...base,
  kind: "joined",
  userId: THEO,
  displayName: "Theo",
};
const friendPr: Extract<InboxItem, { kind: "friendPr" }> = {
  ...base,
  ...legs,
  kind: "friendPr",
  userId: MAYA,
  displayName: "Maya",
  exerciseName: "Squat",
  set: {
    weightG: 100_000,
    reps: 5,
    side: null,
    otherWeightG: null,
    otherReps: null,
    durationS: null,
    distanceM: null,
  } as StoredWorkoutSet,
};
const yourPr: InboxItem = { ...base, ...legs, kind: "yourPr", prCount: 1 };
const month: InboxItem = { ...base, kind: "month", year: 2026, month: 11 };

describe("inboxLine", () => {
  it.each<[string, InboxItem, (string | null)[]]>([
    [
      "one reaction on a set",
      cheer(reacted(maya, "👏", plank)),
      ["Maya", "reacted", "Plank 1:35, Legs, Yesterday", "👏"],
    ],
    [
      "the same person and emoji twice",
      cheer(reacted(maya, "🔥"), reacted(theo, "🔥"), reacted(maya, "💪")),
      ["Maya+Theo", "reacted", "Legs, Yesterday", "🔥💪"],
    ],
    [
      "a comment beside a reaction",
      cheer(said(theo, "Nice one"), reacted(maya, "👏")),
      ["Theo+Maya", "reacted and commented", "Nice one", "👏"],
    ],
    [
      "only comments, from someone without a name",
      cheer(said([MAYA, null], "Nice one")),
      ["Someone", "commented", "Nice one", ""],
    ],
    ["answers", answer, ["Maya+Someone", "answered on Legs", "Tomorrow", ""]],
    ["an invite", joined, ["Theo", "accepted your invite", null, ""]],
    [
      "a friend's PR",
      friendPr,
      ["Maya", "hit a PR", "Squat 100\u00a0kg\u00a0×\u00a05", ""],
    ],
    ["your PR", yourPr, ["", "1 PR in Legs", "Yesterday", ""]],
    [
      "your PRs in a workout without a title",
      { ...yourPr, prCount: 3, workoutTitle: " " },
      ["", "3 PRs in Workout", "Yesterday", ""],
    ],
    ["your month", month, ["", "Your November", null, ""]],
  ])("%s", (_, item, expected) => {
    expect(text(item)).toEqual(expected);
  });

  it("spells out a set for a screen reader", () => {
    const set = {
      ...friendPr.set,
      side: "left",
      otherWeightG: 90_000,
      otherReps: 4,
    } as StoredWorkoutSet;
    expect(line({ ...friendPr, set }).spoken).toBe(
      "Squat left 100 kg × 5, right 90 kg × 4",
    );
  });

  it("keeps room for what long names did", () => {
    expect(shortNames(["Dee", "Jun", "Mira"])).toBe("Dee, Jun and Mira");
    expect(shortNames(["Christopher", "Alexandra", "Jun"])).toBe(
      "Christopher and 2 others",
    );
    expect(shortNames(["Christopher Hughes", "Alexandra"])).toBe(
      "Christopher Hughes and 1 other",
    );
  });

  it("opens what it's about", () => {
    expect(
      [cheer(said(maya, "x")), answer, joined, yourPr, month].map(
        (i) => line(i).href,
      ),
    ).toEqual([
      { pathname: "/history/[id]", params: { id: W } },
      { pathname: "/friend-workout/[id]", params: { id: W } },
      { pathname: "/friend/[userId]", params: { userId: THEO } },
      { pathname: "/history/[id]", params: { id: W } },
      { pathname: "/recap", params: { year: 2026, month: 11 } },
    ]);
    expect(line(friendPr).href).toEqual(line(answer).href);
  });
});

it("leaves out people you removed, and keeps what others did", () => {
  const both = cheer(said(theo, "x"), reacted(maya, "👏"));
  const all = [both, answer, joined, friendPr, yourPr, month];
  expect(withoutPeople(all, new Set())).toEqual(all);
  const rest = withoutPeople(all, new Set([MAYA]));
  expect(rest.map((i) => i.kind)).toEqual([
    "cheer",
    "answer",
    "joined",
    "yourPr",
    "month",
  ]);
  expect(rest.slice(0, 2).map((i) => text(i)[0])).toEqual(["Theo", "Someone"]);
  expect(withoutPeople(all, new Set([MAYA, THEO]))).toEqual([yourPr, month]);
});
