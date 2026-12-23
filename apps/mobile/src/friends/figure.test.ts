import {
  type FriendBody,
  type FriendOverview,
  LIBRARY_EXERCISES,
  MUSCLES,
} from "@lite/core";
import { describe, expect, it } from "vitest";
import { solveRig } from "../stage/body";
import { MOVES, type MoveName, type Tool } from "../stage/moves";
import { figureSpec } from "../stage/person-figure";
import {
  friendAtRest,
  friendLifting,
  heatOfWork,
  LIFTING_MS,
  mostWorked,
} from "./figure";
import { floorOf, inOrder, roomFor } from "./floor-plan";

const DAY = 86_400_000;
const work = (primary: string[], sets: number, days = 0) =>
  ({
    primaryMuscles: primary,
    secondaryMuscles: [],
    sets,
    ageMs: days * DAY,
  }) as FriendBody["work"][number];
const heatOf = (heat: readonly number[], muscle: string) =>
  heat[MUSCLES.indexOf(muscle as (typeof MUSCLES)[number])] ?? 0;

const lifting = (name: string, ageMs: number, weightG: number | null) => {
  const exercise = LIBRARY_EXERCISES.find((e) => e.name === name);
  if (!exercise) throw new Error(name);
  return {
    work: [work(["chest"], 6)],
    lift: {
      workoutId: "w",
      exercise,
      set: { type: "normal", weightG, reps: 5 },
      ageMs,
    },
  } as unknown as FriendBody;
};

describe("what a friend worked lately", () => {
  it("counts recent sets more than old ones", () => {
    const heat = heatOfWork([work(["chest"], 6), work(["quadriceps"], 6, 1)]);
    expect(heatOf(heat, "chest")).toBeGreaterThan(heatOf(heat, "quadriceps"));
    expect(heatOf(heat, "quadriceps")).toBeGreaterThan(0);
  });

  it("leaves out what did little beside the rest", () => {
    const heat = heatOfWork([work(["chest"], 10), work(["biceps"], 2)]);
    expect(heatOf(heat, "biceps")).toBe(0);
    expect(mostWorked(heat)).toEqual(["chest"]);
  });

  it("is nothing for someone who hasn't trained", () => {
    expect(mostWorked(friendAtRest(undefined).heat)).toEqual([]);
  });
});

describe("the lift a friend is on", () => {
  it("repeats it with their plates", () => {
    const f = friendLifting(lifting("Barbell Squat", 60_000, 100_000), "kg");
    expect(f).toMatchObject({ lifting: true, tool: "bar" });
    expect(f.load).toBeDefined();
    expect(figureSpec(f, true)).toMatchObject({ motion: "reps" });
  });

  it("stands still a while after the last set, with the same muscles", () => {
    const body = lifting("Barbell Squat", LIFTING_MS, 100_000);
    const f = friendLifting(body, "kg");
    expect(f).toMatchObject({ lifting: false, move: "idle", tool: "none" });
    expect(heatOf(f.heat, "quadriceps")).toBeGreaterThan(0);
  });

  it("shows recent work before the first set", () => {
    const body = { ...lifting("Barbell Squat", 0, 0), lift: null };
    expect(friendLifting(body, "kg")).toEqual(friendAtRest(body));
  });
});

describe("who stands where", () => {
  const friend = (id: string, kind: string, startedAt = "") =>
    ({
      owner: { userId: id },
      activity: { kind, workout: { startedAt } },
    }) as unknown as FriendOverview;

  it("puts training first, then the latest, and four at most", () => {
    const { shown, more } = inOrder([
      friend("never", "none"),
      friend("old", "last_workout", "2026-06-01T10:00:00Z"),
      friend("new", "last_workout", "2026-06-10T10:00:00Z"),
      friend("live", "training_now", "2026-05-01T10:00:00Z"),
      friend("mid", "last_workout", "2026-06-05T10:00:00Z"),
    ]);
    expect(shown.map((f) => f.owner.userId)).toEqual([
      "live",
      "new",
      "mid",
      "old",
    ]);
    expect(more).toBe(1);
  });

  const HIGH = 226;
  const doing = (move: MoveName, tool: Tool = "none") => ({ move, tool });
  /** Pixels from the left and top edge of a point in the plan's own scene. */
  const at = (
    plan: ReturnType<typeof floorOf>,
    wide: number,
    x: number,
    y: number,
  ) => {
    const { camera, inset } = plan;
    const scale = (HIGH - inset.top - inset.bottom) / camera.height;
    return {
      x: (wide - inset.right) / 2 + x * scale,
      y: (inset.top + HIGH - inset.bottom) / 2 - (y - camera.at[1]) * scale,
    };
  };

  it.each([1, 2, 3, 4])(
    "keeps %i people over their names, clear of the +1",
    (n) => {
      const right = 36;
      const plan = floorOf(
        Array(n).fill(doing("squat")),
        360 - right,
        HIGH,
        right,
      );
      const total = plan.spots.reduce((a, s) => a + s.width, 0);
      expect(total).toBeLessThanOrEqual(324.001);
      // The row under the 3D is centred too, with the +1 at its end.
      let left = (360 - total - right) / 2;
      for (const spot of plan.spots) {
        expect(at(plan, 360, spot.x, 0).x).toBeCloseTo(left + spot.width / 2);
        left += spot.width;
      }
    },
  );

  it("fits a pull-up and plates overhead", () => {
    for (const move of ["pullup", "press"] as const) {
      const top = move === "press" ? 2.33 : 2.42;
      const plan = floorOf([doing(move, "bar")], 360, HIGH);
      expect(at(plan, 360, 0, top).y).toBeGreaterThanOrEqual(0);
    }
  });

  it("gives every move room for hands and feet", () => {
    const tight: string[] = [];
    for (const move of Object.keys(MOVES) as MoveName[]) {
      const { at: poseAt, yaw } = MOVES[move];
      let reach = 0;
      for (let t = 0; t <= 1; t += 0.1) {
        const p = poseAt(t);
        const { handL, handR } = solveRig(p, "male");
        for (const [x, z] of [
          [handL[0], handL[2]],
          [handR[0], handR[2]],
          [p.flx, p.flz],
          [p.frx, p.frz],
        ] as const)
          reach = Math.max(
            reach,
            Math.abs(x * Math.cos(yaw) + z * Math.sin(yaw)),
          );
      }
      // The rest of a hand or a shoe.
      const over = reach + 0.08 - roomFor(doing(move)) / 2;
      if (over > 0) tight.push(`${move} ${over.toFixed(2)}`);
    }
    expect(tight).toEqual([]);
  });

  it("keeps feet by the names when people lie down", () => {
    const plan = floorOf(Array(4).fill(doing("bench", "bar")), 320, HIGH);
    expect(HIGH - at(plan, 320, 0, 0).y).toBeLessThan(25);
  });
});
