import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import type { PullCustomExercise } from "@lite/core";
import { router as expoRouter } from "expo-router";
import { act, screen, waitFor } from "expo-router/testing-library";
import {
  ago,
  BENCH,
  button,
  changed,
  id,
  lift,
  ME,
  NOW,
  open,
  press,
  pressTwice,
  row,
  rows,
  server,
  set,
  type,
  useTestApp,
  workout,
} from "@/test-app";
import { WORKOUT_FINISHED_TITLE } from "./alerts";

const ACTIVE = id("a0");
const CARRY = id("c1");
const PICKER = `/exercises?workoutId=${ACTIVE}`;
const custom = (
  over: Partial<PullCustomExercise> = {},
): PullCustomExercise => ({
  id: CARRY,
  ownerId: ME,
  updatedAt: ago(60),
  name: "Zercher carry",
  kind: "weightReps",
  equipment: "barbell",
  primaryMuscles: ["quadriceps"],
  secondaryMuscles: [],
  archived: false,
  ...over,
});
const entries = () =>
  rows(
    "SELECT exercise_id FROM exercise_entries WHERE workout_id=? ORDER BY position",
    ACTIVE,
  );
const customs = () =>
  rows("SELECT name, archived FROM custom_exercises ORDER BY name");
const finishElsewhere = () =>
  row("UPDATE workouts SET finished_at = ? WHERE id = ?", ago(0), ACTIVE);
describe("exercises", () => {
  useTestApp();
  beforeEach(() => {
    server.workouts = [workout("a0", ME, "Upper", 20, null)];
  });
  const start = async (url = PICKER) => {
    const router = await open("/workout");
    await screen.findByLabelText("You, ready");
    await act(async () => expoRouter.push(url as never));
    await screen.findByLabelText("Search");
    return router;
  };

  it("finds an exercise by name, muscle and equipment, explains it, adds it and remembers it", async () => {
    const router = await start();
    await type("Search", "bench press medium");
    await press(`About ${BENCH}`);
    await press("How to do it");
    expect(await screen.findByText(/^Lie back on a flat bench/)).toBeTruthy();
    await press("Close");
    await press("Add to workout");
    await waitFor(() => expect(router.getPathname()).toBe("/workout"));
    expect(entries()).toHaveLength(1);

    await act(async () => expoRouter.push(PICKER as never));
    expect(
      await screen.findByRole("button", { name: `${BENCH}, Chest, recent` }),
    ).toBeTruthy();
    await press("Pick a muscle by name");
    await press("Forearms", "checkbox");
    await press("Dumbbell", "checkbox");
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: /, Chest/ })).toBeNull(),
    );
    expect(
      (await screen.findAllByRole("button", { name: /, Forearms$/ })).length,
    ).toBeGreaterThan(2);
    await press("Clear search and filters");
    expect(
      await screen.findByRole("button", { name: /, Chest, recent$/ }),
    ).toBeTruthy();
  });

  it("makes an exercise from a search and adds it", async () => {
    const router = await start();
    await type("Search", "Nordic curl");
    await press("Create Nordic curl");
    await press("Pick muscles by name");
    await press("Hamstrings", "checkbox");
    // Once more turns the main muscle into a helping one.
    await press("Glutes", "checkbox");
    await press("Glutes", "checkbox");
    await press("Close");
    await pressTwice("Save and add");
    await waitFor(() => expect(router.getPathname()).toBe("/workout"));
    expect(
      rows(
        "SELECT name, primary_muscles_json AS main, secondary_muscles_json AS helps FROM custom_exercises",
      ),
    ).toEqual([
      { name: "Nordic curl", main: '["hamstrings"]', helps: '["glutes"]' },
    ]);
    expect(entries()).toHaveLength(1);
  });

  it("archives an exercise, keeps it under its own heading and brings it back", async () => {
    server.customExercises = [custom()];
    await start("/exercises");
    await press("Only exercises you made", "checkbox");
    await press("Zercher carry, Quadriceps");
    await press("Exercise options");
    await press("Archive. Hides it from the list and keeps its history");
    await waitFor(() =>
      expect(customs()).toEqual([{ name: "Zercher carry", archived: 1 }]),
    );
    await press("Exercise options");
    await press("Unarchive");
    await waitFor(() =>
      expect(customs()).toEqual([{ name: "Zercher carry", archived: 0 }]),
    );
  });

  it("won't save a name twice, and offers the archived one instead", async () => {
    server.customExercises = [custom({ archived: true })];
    const router = await start("/exercises");
    await press("New exercise");
    await type("Name", " zercher CARRY ");
    await press("Save");
    await press("Bring back Zercher carry");
    await waitFor(() => expect(router.getPathname()).toBe("/exercises"));
    expect(customs()).toEqual([{ name: "Zercher carry", archived: 0 }]);
  });

  it("doesn't offer the archived one while you edit another", async () => {
    server.customExercises = [
      custom({ archived: true }),
      custom({ id: id("c2"), name: "Suitcase carry" }),
    ];
    const router = await start("/exercises");
    await act(async () =>
      expoRouter.push(`/exercises/edit?id=${id("c2")}` as never),
    );
    await type("Name", "Zercher carry");
    await press("Save");
    expect(
      await screen.findByText(
        'You already have an archived exercise called "Zercher carry".',
      ),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Bring back/ })).toBeNull();
    expect(router.getPathname()).toBe("/exercises/edit");
  });

  it("saves only what you changed when another phone edited it meanwhile", async () => {
    server.customExercises = [custom()];
    await start("/exercises");
    await act(async () =>
      expoRouter.push(`/exercises/edit?id=${CARRY}` as never),
    );
    await type("Name", "Zercher walk");
    server.customExercises = [
      custom({
        updatedAt: new Date(NOW + 60_000).toISOString(),
        equipment: "kettlebell",
        primaryMuscles: ["forearms"],
      }),
    ];
    await changed(ME);
    expect(screen.getByLabelText("Name").props.value).toBe("Zercher walk");
    server.pushed.length = 0;
    await press("Save");
    await waitFor(() =>
      expect(
        row("SELECT name, equipment FROM custom_exercises WHERE id=?", CARRY),
      ).toEqual({ name: "Zercher walk", equipment: "kettlebell" }),
    );
    await act(() => jest.advanceTimersByTimeAsync(2_000));
    expect(
      server.pushed.map((op) => ("fields" in op ? op.fields : null)),
    ).toEqual([{ name: "Zercher walk" }]);
  });

  it("adds once when you tap twice", async () => {
    const router = await start();
    await type("Search", "bench press medium");
    await press(`About ${BENCH}`);
    await pressTwice("Add to workout");
    await waitFor(() => expect(router.getPathname()).toBe("/workout"));
    expect(entries()).toHaveLength(1);
  });

  it("says so when the workout was finished on another phone", async () => {
    const router = await start();
    await type("Search", "bench press medium");
    await screen.findByRole("button", { name: `${BENCH}, Chest` });
    finishElsewhere();
    await press(`${BENCH}, Chest`);
    expect(await screen.findByText(WORKOUT_FINISHED_TITLE)).toBeTruthy();
    await waitFor(() => expect(router.getPathname()).toBe("/"));
    expect(entries()).toHaveLength(0);
  });

  it("keeps a new exercise even when its workout is already finished", async () => {
    await start();
    await type("Search", "Nordic curl");
    await press("Create Nordic curl");
    await waitFor(() => button("Save and add"));
    finishElsewhere();
    await press("Save and add");
    expect(await screen.findByText(/^Saved "Nordic curl"\./)).toBeTruthy();
    expect(customs()).toEqual([{ name: "Nordic curl", archived: 0 }]);
    expect(entries()).toHaveLength(0);
  });

  it("shows how a lift has gone and changes the time range", async () => {
    server.workouts = [
      workout(
        "b0",
        ME,
        "Upper",
        20 * 1440,
        20 * 1440 - 50,
        lift("b1", BENCH, set("b2", 80, 5, 20 * 1440 - 10)),
      ),
      workout(
        "b3",
        ME,
        "Upper",
        200 * 1440,
        200 * 1440 - 50,
        lift("b4", BENCH, set("b5", 60, 5, 200 * 1440 - 10)),
      ),
      ...server.workouts,
    ];
    await start("/exercises");
    await type("Search", "bench press medium");
    await press(new RegExp(`^${BENCH}, Chest`));
    expect(await screen.findByLabelText(/^e1RM over 1 session,/)).toBeTruthy();
    await press("All time", "radio");
    expect(await screen.findByLabelText(/^e1RM over 2 sessions,/)).toBeTruthy();
    expect(screen.getByLabelText(/^Heaviest: 80/)).toBeTruthy();
  });
});
