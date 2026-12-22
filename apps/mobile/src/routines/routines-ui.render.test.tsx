import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import type { RoutineExerciseTemplate } from "@lite/core";
import { router as expoRouter } from "expo-router";
import { act, fireEvent, screen, waitFor } from "expo-router/testing-library";
import {
  ago,
  BENCH,
  button,
  changed,
  exerciseId,
  id,
  ME,
  NOW,
  open,
  press,
  pressTwice,
  ROW,
  row,
  rows,
  SQUAT,
  server,
  type,
  useTestApp,
} from "@/test-app";

const PPL = id("b1");
const EMPTY = id("b2");
const PUSH = id("c1");
const planned = (
  name: string,
  sets: [number | null, number][],
  setType = "normal",
): RoutineExerciseTemplate => ({
  exerciseId: exerciseId(name),
  supersetGroup: null,
  restSeconds: null,
  notes: null,
  sets: sets.map(([kg, reps]) => ({
    type: setType,
    weightG: kg === null ? null : kg * 1000,
    reps,
    durationS: null,
    distanceM: null,
  })),
});
const routine = (
  n: string,
  name: string,
  folderId: string | null,
  ...exercises: RoutineExerciseTemplate[]
): (typeof server.routines)[number] => ({
  id: id(n),
  ownerId: ME,
  updatedAt: ago(50),
  name,
  folderId,
  position: Number.parseInt(n, 16) % 16,
  notes: null,
  exercises,
});
const push = () =>
  routine(
    "c1",
    "Push",
    PPL,
    planned(BENCH, [
      [60, 8],
      [60, 8],
    ]),
    planned(SQUAT, [[80, 5]]),
  );
const saved = (name: string) => {
  const r = row("SELECT * FROM routines WHERE name=?", name);
  return {
    folderId: r?.folder_id,
    notes: r?.notes,
    exercises: JSON.parse(
      String(r?.exercises_json ?? "[]"),
    ) as RoutineExerciseTemplate[],
  };
};
const names = () =>
  rows("SELECT name FROM routines ORDER BY name").map((r) => r.name);
const running = () =>
  rows("SELECT title FROM workouts WHERE finished_at IS NULL");

describe("routines", () => {
  useTestApp();
  beforeEach(() => {
    server.routineFolders = [
      { id: PPL, ownerId: ME, updatedAt: ago(60), name: "PPL", position: 0 },
      {
        id: EMPTY,
        ownerId: ME,
        updatedAt: ago(60),
        name: "Extra",
        position: 1,
      },
    ];
    server.routines = [
      push(),
      routine("c2", "Pull", PPL, planned(ROW, [[60, 8]])),
      routine("c3", "Travel", null, planned(SQUAT, [[null, 12]])),
    ];
  });
  const start = async () => {
    const router = await open();
    await press("Routines");
    await waitFor(() => expect(router.getPathname()).toBe("/routines"));
    return router;
  };
  const edit = async (name: string) => {
    await press(new RegExp(`^${name}, \\d`));
    await press(`Edit ${name}`);
    await screen.findByLabelText("Routine name");
  };

  it("puts a routine on, steps to the next and starts it once", async () => {
    const router = await start();
    expect(await screen.findByLabelText("Wearing Travel")).toBeTruthy();
    await press("Next routine");
    expect(await screen.findByLabelText("Wearing Push")).toBeTruthy();
    expect(button("Push, 2 exercises · 3 sets")).toBeTruthy();
    await pressTwice("Start Push");
    await waitFor(() => expect(router.getPathname()).toBe("/workout"));
    expect(running()).toEqual([{ title: "Push" }]);
    expect(await screen.findByLabelText(/^0 of 3 sets done/)).toBeTruthy();
  });

  it("offers the running workout instead of starting a second", async () => {
    const router = await start();
    await press("Start Travel");
    await waitFor(() => expect(router.getPathname()).toBe("/workout"));
    await act(async () => expoRouter.push("/routines"));
    await press("Start Travel");
    expect(await screen.findByText("You're already in a workout")).toBeTruthy();
    await press("Go to workout");
    await waitFor(() => expect(router.getPathname()).toBe("/workout"));
    expect(running()).toHaveLength(1);
  });

  it("makes a routine with lifts, targets, rest, notes and a new folder", async () => {
    server.routines = [];
    server.routineFolders = [];
    const router = await start();
    await press("New routine");
    await press("Create routine");
    expect(await screen.findByText("Give it a name.")).toBeTruthy();
    await type("Routine name", "Push");
    expect(screen.queryByText("Give it a name.")).toBeNull();
    await press("Put it in a folder");
    await press("New folder");
    await type("Folder name", "PPL");
    await press("Create folder");
    await press("Add a note");
    await type("Routine note", "  Bench first.  ");

    const [add] = await screen.findAllByRole("button", {
      name: "Add exercises",
    });
    if (add) await fireEvent.press(add);
    await type("Search", "bench press medium");
    await press(`${BENCH}, Chest`);
    await type("Search", "barbell squat");
    await press("Barbell Squat, Quadriceps");
    expect(
      await screen.findByRole("button", {
        name: "Barbell Squat, chosen, number 2, Quadriceps",
      }),
    ).toBeTruthy();
    await pressTwice("Add 2 exercises");

    // Three sets come planned. The first gets a weight, a rep target and a type.
    await press(new RegExp(`^${BENCH}, set 1, Normal`));
    const step = async (name: string) =>
      fireEvent(await screen.findByLabelText(name), "accessibilityAction", {
        nativeEvent: { actionName: "increment" },
      });
    await step("Weight in kg");
    await step("Reps");
    await press("Warm-up", "radio");
    await press("Rest 2:00", "radio");
    await type(`Note for ${BENCH}`, "Pause the last rep");
    await press(`Move ${BENCH} later`);
    await press("Close");
    await press(/Create routine/);
    await waitFor(() => expect(router.getPathname()).toBe("/routines"));

    const r = saved("Push");
    expect(r.notes).toBe("Bench first.");
    expect(r.folderId).toBe(row("SELECT id FROM routine_folders")?.id);
    expect(r.exercises.map((e) => e.exerciseId)).toEqual([
      exerciseId(SQUAT),
      exerciseId(BENCH),
    ]);
    expect(r.exercises[1]).toMatchObject({
      restSeconds: 120,
      notes: "Pause the last rep",
    });
    expect(r.exercises[1]?.sets[0]).toMatchObject({
      type: "warmup",
      weightG: 20_000,
      reps: 1,
    });
    await act(() => jest.advanceTimersByTimeAsync(2_000));
    expect(server.pushed.map((op) => op.entity)).toContain("routine");
  });

  it("asks before dropping changes, and saves the new order", async () => {
    const router = await start();
    await edit("Push");
    // Untouched, it lets you go.
    await act(async () => expoRouter.back());
    await waitFor(() => expect(router.getPathname()).toBe("/routines"));

    await press("Edit Push");
    await type("Routine name", "Push A");
    await act(async () => expoRouter.back());
    expect(await screen.findByText("Discard your changes?")).toBeTruthy();
    await press("Keep editing");
    expect(router.getPathname()).toBe("/routines/edit");
    await press(`${BENCH}, 2 sets`);
    await press(`Move ${BENCH} later`);
    await press("Delete set 1");
    await press("Close");
    await press("Save routine");
    await waitFor(() => expect(router.getPathname()).toBe("/routines"));
    expect(
      saved("Push A").exercises.map((e) => [e.exerciseId, e.sets.length]),
    ).toEqual([
      [exerciseId(SQUAT), 1],
      [exerciseId(BENCH), 1],
    ]);

    await press("Edit Push A");
    await type("Routine name", "Nope");
    await act(async () => expoRouter.back());
    await press("Discard");
    await waitFor(() => expect(router.getPathname()).toBe("/routines"));
    expect(names()).toEqual(["Pull", "Push A", "Travel"]);
  });

  it("saves only what changed, keeping what another phone edited", async () => {
    const router = await start();
    await edit("Push");
    server.routines = [
      {
        ...push(),
        notes: "From the tablet",
        updatedAt: new Date(NOW + 1).toISOString(),
      },
    ];
    await changed(ME);
    await waitFor(() => expect(saved("Push").notes).toBe("From the tablet"));
    await type("Routine name", "Push A");
    await press("Save routine");
    await waitFor(() => expect(router.getPathname()).toBe("/routines"));
    expect(saved("Push A").notes).toBe("From the tablet");
    expect(row("SELECT id FROM routines WHERE name='Push A'")?.id).toBe(PUSH);
  });

  it("asks for a type on a set this app doesn't know", async () => {
    server.routines = [
      routine("c1", "Push", null, planned(BENCH, [[60, 3]], "cluster")),
    ];
    const router = await start();
    await press("Edit Push");
    await type("Routine name", "Push B");
    await press("Save routine");
    await press(
      /^Barbell Bench.*, a set type lite doesn't know, .*needs fixing$/,
    );
    await press("Normal", "radio");
    await press("Close");
    await press("Save routine");
    await waitFor(() => expect(router.getPathname()).toBe("/routines"));
    expect(saved("Push B").exercises[0]?.sets[0]?.type).toBe("normal");
  });

  it("duplicates, moves and deletes a routine", async () => {
    await start();
    await press(/^Push, 2/);
    await press("Push options");
    await press("Duplicate");
    await press(/^Push \(Copy\), 2 exercises/);
    await press("Push (Copy) options");
    await press("Move to a folder");
    await press("Extra");
    await waitFor(() => expect(saved("Push (Copy)").folderId).toBe(EMPTY));
    await press("Push (Copy) options");
    await press("Delete");
    expect(await screen.findByText("Delete Push (Copy)?")).toBeTruthy();
    await press("Delete");
    await waitFor(() => expect(names()).toEqual(["Pull", "Push", "Travel"]));
  });

  it("makes, renames and deletes folders, and keeps their routines", async () => {
    await start();
    await press("New routine or folder");
    await press("New folder");
    await type("Folder name", "Arms\u0000");
    await press("Save");
    expect(
      await screen.findByText("Remove the unusual characters."),
    ).toBeTruthy();
    await type("Folder name", "Arms");
    expect(screen.queryByText("Remove the unusual characters.")).toBeNull();
    await press("Save");
    expect(
      await screen.findByRole("button", { name: "New routine in Arms" }),
    ).toBeTruthy();

    await press("PPL options");
    await press("Rename");
    await type("Folder name", "Split");
    await press("Save");
    await press("Split options");
    await press("Delete");
    expect(
      await screen.findByText("Its routines stay, outside any folder."),
    ).toBeTruthy();
    await press("Delete");
    await waitFor(() => expect(saved("Push").folderId).toBeNull());
    expect(names()).toEqual(["Pull", "Push", "Travel"]);
  });

  it("shows a missing routine and a way back", async () => {
    const router = await start();
    await act(async () =>
      expoRouter.push(`/routines/edit?id=${id("ff")}` as never),
    );
    await press("Back");
    await waitFor(() => expect(router.getPathname()).toBe("/routines"));
  });
});
