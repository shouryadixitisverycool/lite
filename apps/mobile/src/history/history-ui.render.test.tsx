import { beforeEach, describe, expect, it } from "@jest/globals";
import { router as expoRouter } from "expo-router";
import { act, screen, waitFor } from "expo-router/testing-library";
import {
  ago,
  BENCH,
  button,
  friends,
  id,
  JUN,
  lift,
  ME,
  MIRA,
  open,
  press,
  ROW,
  row,
  rows,
  server,
  set,
  type,
  useTestApp,
  workout,
} from "@/test-app";

const day = 24 * 60;
const PUSH = id("b1");
const stored = () => row("SELECT title, notes FROM workouts WHERE id=?", PUSH);

describe("your history", () => {
  useTestApp();
  beforeEach(() => {
    friends();
    server.workouts = [
      workout(
        "b1",
        ME,
        "Push",
        2 * day,
        2 * day - 60,
        lift("e1", BENCH, set("f1", 100, 5, 2 * day - 10, ["weight", "e1rm"])),
        lift("e2", ROW, set("f2", 60, 8, 2 * day - 30)),
      ),
      workout(
        "b2",
        ME,
        "Push",
        9 * day,
        9 * day - 50,
        lift("e3", BENCH, set("f3", 90, 5, 9 * day - 10)),
      ),
    ];
    server.reactions = [MIRA, JUN].map((ownerId, i) => ({
      id: id(`e${i}0`),
      ownerId,
      targetOwnerId: ME,
      workoutId: PUSH,
      setId: id("f1"),
      removed: false,
      updatedAt: ago(60),
    }));
  });

  it("shows your page with totals, and a friend's high five on the way in", async () => {
    const router = await open();
    expect(
      await screen.findByRole("button", {
        name: /^Mira, hand up for a high five/,
      }),
    ).toBeTruthy();
    await press(/^You, /);
    // Now that you're up close, your body opens your page.
    await press(/^You, /);
    await waitFor(() => expect(router.getPathname()).toBe("/you"));
    expect(await screen.findByLabelText(/^2 workouts, 2 in/)).toBeTruthy();
    expect(screen.getByLabelText("Lifted 1,430 kg in all")).toBeTruthy();
  });

  it("pages back through every workout", async () => {
    server.workouts = Array.from({ length: 25 }, (_, i) =>
      workout(
        `d${i + 10}`,
        ME,
        `Day ${i + 1}`,
        (i + 1) * day,
        (i + 1) * day - 40,
        lift(
          `d1${i + 10}`,
          BENCH,
          set(`d2${i + 10}`, 50, 5, (i + 1) * day - 9),
        ),
      ),
    );
    await open("/history");
    expect(await screen.findByText("June 2026")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Day 25, / })).toBeNull();
    await press("Older workouts");
    expect(await screen.findByText("25 workouts")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Older workouts" })).toBeNull();
  });

  it("shows a workout against the last one, with records and high fives", async () => {
    await open(`/history/${PUSH}`);
    expect(await screen.findByLabelText("Your body after Push")).toBeTruthy();
    expect(
      screen.getByLabelText(/^Set 1, 100 kg × 5, record: .*, high fives from /),
    ).toBeTruthy();
    expect(screen.getByLabelText("1 record")).toBeTruthy();
    expect(screen.getByLabelText(/^Against Push, .*Sets \+1/)).toBeTruthy();
  });

  it("edits the title and note of a finished workout", async () => {
    await open(`/history/${PUSH}`);
    await press("Workout options");
    await type("Workout title", "Push day", { blur: true });
    await type("Workout note", "  Felt strong  ", { blur: true });
    await waitFor(() =>
      expect(stored()).toEqual({ title: "Push day", notes: "Felt strong" }),
    );
  });

  it("saves it as a routine under the title you just typed", async () => {
    await open(`/history/${PUSH}`);
    await press("Workout options");
    await type("Workout title", "Push A");
    await press("Save as routine");
    expect(
      await screen.findByText(/^"Push A" is in your routines with 2 exercises/),
    ).toBeTruthy();
    expect(rows("SELECT name FROM routines")).toEqual([{ name: "Push A" }]);
    await waitFor(() => expect(stored()?.title).toBe("Push A"));
  });

  it("deletes a workout after asking and goes back", async () => {
    const router = await open("/history");
    await press(/^Push, 2 days ago/);
    await waitFor(() => expect(router.getPathname()).toBe(`/history/${PUSH}`));
    await press("Workout options");
    await press("Delete workout");
    expect(await screen.findByText(/^"Push" and its 2 sets\./)).toBeTruthy();
    await press("Delete");
    await waitFor(() => expect(router.getPathname()).toBe("/history"));
    expect(stored()).toBeUndefined();
    expect(await screen.findByText("1 workout")).toBeTruthy();
  });

  it("stays where you went when a delete finishes late, and says it's gone after", async () => {
    const router = await open(`/history/${PUSH}`);
    await press("Workout options");
    await press("Delete workout");
    await screen.findByText("Delete workout?");
    await act(async () => expoRouter.push("/exercises"));
    await press("Delete");
    await waitFor(() => expect(stored()).toBeUndefined());
    expect(router.getPathname()).toBe("/exercises");
    await act(async () => expoRouter.back());
    expect(await screen.findByText("This workout is gone")).toBeTruthy();
  });

  it("starts empty without inventing anything", async () => {
    server.workouts = [];
    server.reactions = [];
    await open("/history");
    expect(await screen.findByText("No workouts yet")).toBeTruthy();
    expect(button("Back")).toBeTruthy();
  });
});
