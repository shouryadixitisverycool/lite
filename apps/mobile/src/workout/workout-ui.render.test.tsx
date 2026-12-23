import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import { router as expoRouter } from "expo-router";
import { act, fireEvent, screen, waitFor } from "expo-router/testing-library";
import {
  BENCH,
  changed,
  id,
  lift,
  ME,
  NOW,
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

const ACTIVE = id("a0");
/** Bench with one set done, one planned heavier and one empty, then rows. */
const active = (prKinds: string[] = []) =>
  workout(
    "a0",
    ME,
    "Upper",
    20,
    null,
    lift(
      "e1",
      BENCH,
      set("f1", 80, 5, 10, prKinds),
      set("f2", 90, 5),
      set("f3", null, null),
    ),
    lift("e2", ROW, set("f4", null, null)),
  );
const week = 7 * 24 * 60;

describe("active workout", () => {
  useTestApp();
  beforeEach(() => {
    server.workouts = [
      // Last week's bench, so today's has something to beat.
      workout(
        "b0",
        ME,
        "Upper",
        week,
        week - 50,
        lift("b1", BENCH, set("b2", 80, 5, week - 10)),
      ),
      active(),
    ];
  });
  const start = async () => {
    const router = await open("/workout");
    await screen.findByLabelText(/^1 of 4 sets done/);
    return router;
  };

  it("logs the next set in one press, starts the rest, and takes it back", async () => {
    await start();
    await press("Log set 2");
    expect(
      await screen.findByRole("button", {
        name: "Normal 2, done, 90 × 5, record",
      }),
    ).toBeTruthy();
    expect(
      row(
        "SELECT completed_at IS NOT NULL AS done FROM sets WHERE id=?",
        id("f2"),
      ),
    ).toEqual({ done: 1 });
    expect(await screen.findByLabelText(/^Resting, /)).toBeTruthy();
    await press("15 seconds more");
    await press("Skip rest");
    expect(screen.queryByLabelText(/^Resting, /)).toBeNull();

    // A press on a finished set picks it, and the big button undoes it.
    await press(/^Normal 2, done/);
    await press("Mark set 2 not done");
    await waitFor(() =>
      expect(row("SELECT completed_at FROM sets WHERE id=?", id("f2"))).toEqual(
        { completed_at: null },
      ),
    );
  });

  it("celebrates a record you just set, and never one from a pull", async () => {
    await start();
    await press("Log set 2");
    // 90 kg × 5 beats last week's 80 kg × 5.
    await press(/^3 new PRs, 90 kg × 5\. Dismiss$/);
    expect(screen.queryByRole("button", { name: /Dismiss$/ })).toBeNull();

    server.workouts = [
      { ...active(["reps"]), updatedAt: new Date(NOW + 1000).toISOString() },
    ];
    await changed(ME);
    expect(
      await screen.findByRole("button", { name: /^Normal 1, done.*record$/ }),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Dismiss$/ })).toBeNull();
  });

  it("sets weight and reps by step and by typing", async () => {
    await start();
    const step = async (name: string, actionName: string) =>
      fireEvent(await screen.findByLabelText(name), "accessibilityAction", {
        nativeEvent: { actionName },
      });
    await step("Reps", "increment");
    await waitFor(() =>
      expect(row("SELECT reps FROM sets WHERE id=?", id("f2"))).toEqual({
        reps: 6,
      }),
    );
    await step("Weight in kg", "activate");
    for (const k of ["1", "0", "2", "Point", "5"]) await press(k);
    await press("Set");
    await waitFor(() =>
      expect(row("SELECT weight_g FROM sets WHERE id=?", id("f2"))).toEqual({
        weight_g: 102_500,
      }),
    );
  });

  it("counts every quick tap on reps", async () => {
    await start();
    const reps = await screen.findByLabelText("Reps");
    // Three in one go, before any save or re-read can land.
    await act(async () => {
      for (let i = 0; i < 3; i++)
        reps.props.onAccessibilityAction({
          nativeEvent: { actionName: "increment" },
        });
    });
    await waitFor(() =>
      expect(row("SELECT reps FROM sets WHERE id=?", id("f2"))).toEqual({
        reps: 8,
      }),
    );
    await waitFor(() =>
      expect(screen.getByLabelText("Reps").props.accessibilityValue.text).toBe(
        "8",
      ),
    );
  });

  it("repeats your last set in one press when last time had no such set", async () => {
    await start();
    await press("Normal 3");
    expect(
      (await screen.findByLabelText("Reps")).props.accessibilityValue.text,
    ).toBe("5, from your last set");
    await press("Log set 3");
    expect(
      await screen.findByRole("button", { name: /^Normal 3, done, 80 × 5/ }),
    ).toBeTruthy();
  });

  it("asks for the weight and the reps instead of logging a set without them, and takes 0", async () => {
    await start();
    await press(new RegExp(`^${ROW}`));
    const logged = () =>
      row(
        "SELECT weight_g, reps, completed_at IS NOT NULL AS done FROM sets WHERE id=?",
        id("f4"),
      );
    await press("Log set 1");
    // The pad shows 0 for no weight, and Set takes it.
    await press("Set");
    await waitFor(() =>
      expect(logged()).toEqual({ weight_g: 0, reps: null, done: 0 }),
    );
    await press("Log set 1");
    // No reps isn't a set, so the pad waits for a number.
    await press("Set");
    await press("6");
    await press("Set");
    await waitFor(() =>
      expect(logged()).toEqual({ weight_g: 0, reps: 6, done: 0 }),
    );
    await press("Log set 1");
    await waitFor(() =>
      expect(logged()).toEqual({ weight_g: 0, reps: 6, done: 1 }),
    );
  });

  it("keeps the options within reach while you rest", async () => {
    await start();
    await press("Log set 2");
    await screen.findByLabelText(/^Resting, /);
    await press("Lift and workout options");
    expect(
      await screen.findByRole("button", { name: `Remove ${BENCH}` }),
    ).toBeTruthy();
  });

  it("changes a set's type, adds one and deletes one", async () => {
    await start();
    await press("Normal 2");
    await press("Warm-up");
    await waitFor(() =>
      expect(row("SELECT type FROM sets WHERE id=?", id("f2"))).toEqual({
        type: "warmup",
      }),
    );
    await press("Add set");
    expect(await screen.findByLabelText(/^1 of 5 sets done/)).toBeTruthy();

    // A logged set asks first.
    await press(/^Normal 1, done/);
    await press(/^Normal 1, done/);
    await press("Delete set");
    expect(await screen.findByText("Delete this set?")).toBeTruthy();
    await press("Delete");
    await waitFor(() =>
      expect(row("SELECT id FROM sets WHERE id=?", id("f1"))).toBeUndefined(),
    );
  });

  it("edits the title and notes, moves a lift and sets its rest", async () => {
    await start();
    await press("Lift and workout options");
    await type("Workout title", "Upper A", { blur: true });
    await type("Workout note", "Shoulder felt fine", { blur: true });
    await type("Note for this lift", "Strap on", { blur: true });
    await press("Rest 2:00", "radio");
    await waitFor(() => {
      expect(
        row("SELECT title, notes FROM workouts WHERE id=?", ACTIVE),
      ).toEqual({ title: "Upper A", notes: "Shoulder felt fine" });
      expect(
        row(
          "SELECT notes, rest_seconds FROM exercise_entries WHERE id=?",
          id("e1"),
        ),
      ).toEqual({ notes: "Strap on", rest_seconds: 120 });
    });
    await press(`Move ${BENCH} later`);
    await waitFor(() =>
      expect(
        rows(
          "SELECT id FROM exercise_entries WHERE workout_id=? ORDER BY position",
          ACTIVE,
        ),
      ).toEqual([{ id: id("e2") }, { id: id("e1") }]),
    );
  });

  it("asks before removing a lift with logged sets", async () => {
    await start();
    await press("Lift and workout options");
    await press(`Remove ${BENCH}`);
    expect(await screen.findByText("Deletes its 1 logged set.")).toBeTruthy();
    await press("Remove");
    expect(await screen.findByLabelText(/^0 of 1 sets done/)).toBeTruthy();
    await press("Lift and workout options");
    await press(`Remove ${ROW}`);
    expect(await screen.findByLabelText("You, ready")).toBeTruthy();
    expect(
      rows("SELECT id FROM exercise_entries WHERE workout_id=?", ACTIVE),
    ).toEqual([]);
  });

  it("leaves it running and comes back in one press", async () => {
    const router = await start();
    await press("Leave the workout running");
    await waitFor(() => expect(router.getPathname()).toBe("/"));
    await press("Back to your workout");
    await waitFor(() => expect(router.getPathname()).toBe("/workout"));
  });

  it("finishes after saying what it drops, then shows the summary", async () => {
    const router = await start();
    await press("Finish workout");
    expect(await screen.findByText("Drops 3 sets you didn't do.")).toBeTruthy();
    await press("Finish");
    await waitFor(() =>
      expect(router.getPathname()).toBe(`/history/${ACTIVE}`),
    );
    expect(
      row(
        "SELECT finished_at IS NOT NULL AS done FROM workouts WHERE id=?",
        ACTIVE,
      ),
    ).toEqual({ done: 1 });
    expect(await screen.findByLabelText("Your body after Upper")).toBeTruthy();
    await press("Done");
    await waitFor(() => expect(router.getPathname()).toBe("/"));
  });

  it("discards after confirming and goes home", async () => {
    const router = await start();
    await press("Lift and workout options");
    await type("Workout title", "Typed, then discarded");
    await press("Discard workout");
    expect(
      await screen.findByText("Deletes 1 logged set. You can't undo this."),
    ).toBeTruthy();
    await press("Discard");
    await waitFor(() => expect(router.getPathname()).toBe("/"));
    expect(row("SELECT id FROM workouts WHERE id=?", ACTIVE)).toBeUndefined();
  });

  it("doesn't cover a screen you opened while it was finishing", async () => {
    const router = await start();
    await press("Finish workout");
    await screen.findByText("Finish?");
    await act(async () => expoRouter.push("/exercises"));
    await press("Finish");
    await waitFor(() =>
      expect(
        row(
          "SELECT finished_at IS NOT NULL AS done FROM workouts WHERE id=?",
          ACTIVE,
        ),
      ).toEqual({ done: 1 }),
    );
    await act(() => jest.advanceTimersByTimeAsync(100));
    expect(router.getPathname()).toBe("/exercises");
  });
});
