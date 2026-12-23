import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import type { PullWorkout } from "@lite/core";
import { router as expoRouter } from "expo-router";
import { act, fireEvent, screen, waitFor } from "expo-router/testing-library";
import { Share } from "react-native";
import { State } from "react-native-gesture-handler";
import {
  fireGestureHandler,
  getByGestureTestId,
} from "react-native-gesture-handler/jest-utils";
import { stage } from "@/stage/stage";
import {
  ago,
  BENCH,
  button,
  changed,
  friends,
  INVITE_TOKEN,
  id,
  JUN,
  lift,
  ME,
  MIRA,
  open,
  press,
  pressTwice,
  ROW,
  row,
  rows,
  SAM,
  SERVER_URL,
  SQUAT,
  server,
  set,
  type,
  useTestApp,
  workout,
} from "@/test-app";

const LIVE = id("b1");
const PUSH = id("b2");
const PR_SET = id("f5");
const CARRY = id("c1");
const day = 24 * 60;
const go = (path: string) => act(async () => expoRouter.push(path as never));

/** Mira has squatted twice and is still going. Jun benched a record two days ago. */
const mirasLegs = () =>
  workout(
    "b1",
    MIRA,
    "Legs",
    20,
    null,
    lift("e1", SQUAT, set("f1", 80, 5, 10), set("f2", 80, 5, 4)),
  );
const junsPush = (): PullWorkout => {
  const carry = lift("e3", ROW, set("f7", 60, 8, 2 * day + 5));
  return workout(
    "b2",
    JUN,
    "Push",
    2 * day + 60,
    2 * day,
    lift(
      "e2",
      BENCH,
      set("f3", 60, 8, 2 * day + 50),
      set("f4", 60, 8, 2 * day + 40),
      set("f5", 65, 5, 2 * day + 30, ["weight"]),
    ),
    { ...carry, exerciseId: CARRY, notes: "Slow", sets: carry.sets },
  );
};
const count = (sql: string) => row(`SELECT COUNT(*) AS n FROM ${sql}`)?.n;
const removed = () =>
  row("SELECT removed FROM reactions WHERE set_id=?", PR_SET);

describe("the crew", () => {
  useTestApp();
  beforeEach(() => {
    friends();
    server.workouts = [mirasLegs(), junsPush()];
    server.customExercises = [
      {
        id: CARRY,
        ownerId: JUN,
        updatedAt: ago(90 * day),
        name: "Zercher carry",
        kind: "weightReps",
        equipment: "barbell",
        primaryMuscles: ["quadriceps"],
        secondaryMuscles: [],
        archived: false,
      },
    ];
  });

  it("opens on everyone, goes up to a friend and gives a high five", async () => {
    await open();
    expect(
      await screen.findByRole("button", {
        name: /^Mira, training now, Barbell Squat, 2 sets, warm: quadriceps/,
      }),
    ).toBeTruthy();
    await press(/^Jun, new record, warm: /);
    await press(`High five Jun for a record: ${BENCH} 65 kg × 5`);
    await waitFor(() => expect(removed()).toEqual({ removed: 0 }));
    await act(() => jest.advanceTimersByTimeAsync(2_000));
    expect(server.pushed.map((op) => op.entity)).toContain("reaction");
    // Given once, so it isn't offered again here.
    expect(screen.queryByRole("button", { name: /^High five Jun/ })).toBeNull();
    await press("Back");
    expect(
      await screen.findByRole("button", { name: /^Jun, Push, .*, 1 record$/ }),
    ).toBeTruthy();
  });

  it("walks up to the body you touch, and opens its page on the second touch", async () => {
    const router = await open();
    await screen.findByRole("button", { name: /^Mira, training now/ });
    const touch = (id: string) =>
      act(async () => {
        const pick = jest
          .spyOn(stage, "pick")
          .mockReturnValue({ id, muscle: null, distance: 0 });
        fireGestureHandler(getByGestureTestId("body-tap"));
        pick.mockRestore();
      });
    await touch(JUN);
    expect(
      await screen.findByRole("button", { name: "Jun's page" }),
    ).toBeTruthy();
    expect(router.getPathname()).toBe("/");
    await touch(JUN);
    await waitFor(() => expect(router.getPathname()).toBe(`/friend/${JUN}`));
  });

  it("gives nothing when the system takes a drag away beside a friend", async () => {
    await open();
    await screen.findByRole("button", { name: /^Jun, new record/ });
    const drag = (end: typeof State.END | typeof State.CANCELLED) =>
      act(async () => {
        const spies = [
          jest
            .spyOn(stage, "pick")
            .mockReturnValue({ id: ME, muscle: null, distance: 0 }),
          jest.spyOn(stage, "lift").mockReturnValue(true),
          jest.spyOn(stage, "carry").mockReturnValue(JUN),
        ];
        fireGestureHandler(getByGestureTestId("body-lift"), [
          { state: State.BEGAN },
          { state: State.ACTIVE },
          { state: State.ACTIVE, translationX: 60 },
          { state: end, translationX: 60 },
        ]);
        for (const s of spies) s.mockRestore();
      });
    await drag(State.CANCELLED);
    await act(() => jest.advanceTimersByTimeAsync(2_000));
    expect(removed()).toBeUndefined();
    expect(screen.queryByRole("button", { name: "Jun's page" })).toBeNull();
    // Let go there, and it counts.
    await drag(State.END);
    await waitFor(() => expect(removed()).toEqual({ removed: 0 }));
    expect(
      await screen.findByRole("button", { name: "Jun's page" }),
    ).toBeTruthy();
  });

  it("shows an empty spot for a link it doesn't know", async () => {
    const router = await open("/nothing/here");
    expect(await screen.findByText("Nobody here")).toBeTruthy();
    await press("Back to your crew");
    await waitFor(() => expect(router.getPathname()).toBe("/"));
  });

  it("watches a live friend: sets appear as they sync, then the workout finishes", async () => {
    const router = await open();
    await press(/^Mira, training now/);
    await press("Watch Mira train");
    await waitFor(() =>
      expect(router.getPathname()).toBe(`/friend-workout/${LIVE}`),
    );
    expect(
      await screen.findByLabelText(`Mira, training now, ${SQUAT}`),
    ).toBeTruthy();
    expect(screen.getByLabelText("2 sets")).toBeTruthy();

    const live = mirasLegs();
    live.updatedAt = ago(0);
    live.entries[0]?.sets.push({
      ...set("f6", 85, 3, 0, ["weight"]),
      position: 2,
    });
    server.workouts = [live, junsPush()];
    await changed(MIRA);
    expect(
      await screen.findByRole("button", {
        name: "Set 3, 85 kg × 3, record: Weight",
      }),
    ).toBeTruthy();
    expect(screen.getByLabelText("3 sets")).toBeTruthy();

    server.workouts = [{ ...live, finishedAt: ago(0) }, junsPush()];
    await changed(MIRA);
    expect(await screen.findByLabelText("Mira, Legs")).toBeTruthy();
  });

  it("says a workout went quiet instead of calling it finished", async () => {
    server.workouts = [
      { ...mirasLegs(), startedAt: ago(4 * 60 + 20), updatedAt: ago(4 * 60) },
    ];
    await open(`/friend-workout/${LIVE}`);
    expect(await screen.findByText(/Not finished/)).toBeTruthy();
    expect(screen.queryByLabelText(/training now/)).toBeNull();
  });

  it("shows a friend who only just started", async () => {
    server.workouts = [workout("b1", MIRA, "Legs", 0, null)];
    await open(`/friend-workout/${LIVE}`);
    expect(
      await screen.findByLabelText("Mira, training now, just started"),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Copy Mira/ })).toBeNull();
  });

  it("gives and takes back a high five on a friend's workout", async () => {
    await open(`/friend-workout/${PUSH}`);
    expect(await screen.findByLabelText("Set 2, 60 kg × 8")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: /^Zercher carry\. / }),
    ).toBeTruthy();
    await press("Set 3, 65 kg × 5, record: Weight");
    await press("Set 3, 65 kg × 5, record: Weight, high fives from you");
    expect(
      await screen.findByRole("button", {
        name: "Set 3, 65 kg × 5, record: Weight",
      }),
    ).toBeTruthy();
    expect(removed()).toEqual({ removed: 1 });
  });

  it("copies a friend's workout and starts it, with their own exercise", async () => {
    const router = await open(`/friend-workout/${PUSH}`);
    await press("Copy Jun's workout and start it");
    await waitFor(() => expect(router.getPathname()).toBe("/workout"));
    expect(await screen.findByLabelText(/^0 of 4 sets done/)).toBeTruthy();
    expect(
      rows("SELECT name FROM custom_exercises WHERE owner_id=?", ME),
    ).toEqual([{ name: "Zercher carry" }]);

    // A second copy offers the workout you're in.
    await go(`/friend-workout/${PUSH}`);
    await press("Copy Jun's workout and start it");
    expect(await screen.findByText("You're already in a workout")).toBeTruthy();
    await press("Go to workout");
    await waitFor(() => expect(router.getPathname()).toBe("/workout"));
    expect(count("workouts WHERE finished_at IS NULL AND source='app'")).toBe(
      2, // Mira's and yours
    );
  });

  it("saves a friend's workout as a routine and says what it added", async () => {
    await open(`/friend-workout/${PUSH}`);
    await press("Save as routine");
    expect(await screen.findByText("Saved as routine")).toBeTruthy();
    expect(
      screen.getByText(
        '"Push" is in your routines with 2 exercises and 4 sets.\n\n1 custom exercise was added to your exercises.',
      ),
    ).toBeTruthy();
    expect(rows("SELECT name FROM routines")).toEqual([{ name: "Push" }]);
  });

  it("shows a missing workout and a way back", async () => {
    const router = await open(`/friend-workout/${id("ff")}`);
    expect(await screen.findByText("This workout is gone")).toBeTruthy();
    await press("Back");
    await waitFor(() => expect(router.getPathname()).toBe("/"));
  });

  it("shows a friend's page with their numbers, best lifts and older workouts", async () => {
    server.workouts = [
      junsPush(),
      ...Array.from({ length: 24 }, (_, i) =>
        workout(
          `d${i + 10}`,
          JUN,
          `Old ${i}`,
          (i + 4) * day,
          (i + 4) * day - 40,
          lift(
            `d1${i + 10}`,
            BENCH,
            set(`d2${i + 10}`, 50, 5, (i + 4) * day - 10),
          ),
        ),
      ),
    ];
    const router = await open(`/friend/${JUN}`);
    expect(await screen.findByLabelText(/^Jun\. Warm: /)).toBeTruthy();
    expect(screen.getByLabelText(/^25 workouts, \d+ in the last/)).toBeTruthy();
    expect(screen.getByLabelText(/^Streak: /)).toBeTruthy();
    expect(
      screen.getByRole("button", {
        name: `Best ${BENCH}: 60 kg × 8, one rep max about 76 kg`,
      }),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Old 23, / })).toBeNull();
    await press("Older workouts");
    await press(/^Old 23, /);
    await waitFor(() =>
      expect(router.getPathname()).toBe(`/friend-workout/${id("d33")}`),
    );
  });

  const removeJun = async () => {
    const router = await open();
    await press(/^Jun, new record/);
    await press("Jun's page");
    await press("Jun options");
    await press("Remove friend");
    expect(await screen.findByText("Remove Jun?")).toBeTruthy();
    return router;
  };
  const noJun = () =>
    waitFor(() =>
      expect(screen.queryByRole("button", { name: /^Jun, / })).toBeNull(),
    );

  it("removes a friend after asking", async () => {
    const router = await removeJun();
    await press("Remove");
    await waitFor(() => expect(router.getPathname()).toBe("/"));
    expect(server.calls).toContain(`DELETE /v1/friends/${JUN}`);
    await noJun();
    expect(button(/^Mira, /)).toBeTruthy();
  });

  it("leaves a removed friend's page before the pull lands, and hides them everywhere", async () => {
    const router = await removeJun();
    let release = () => {};
    server.holdPull = new Promise((r) => {
      release = r;
    });
    await press("Remove");
    await waitFor(() => expect(router.getPathname()).toBe("/"));
    await noJun();
    await go(`/friend/${JUN}`);
    expect(await screen.findByText("Not friends any more")).toBeTruthy();
    await go(`/compare/${JUN}`);
    await waitFor(() => expect(router.getPathname()).toBe(`/compare/${JUN}`));
    expect(await screen.findByText("Not friends any more")).toBeTruthy();
    await go("/leaderboards");
    expect(await screen.findByLabelText(/^\d, Mira, /)).toBeTruthy();
    expect(screen.queryByLabelText(/^\d, Jun, /)).toBeNull();
    server.holdPull = null;
    await act(async () => release());
  });

  it("treats a friend who already left as removed", async () => {
    const router = await removeJun();
    server.owners = server.owners.filter((o) => o.userId !== JUN);
    await press("Remove");
    await waitFor(() => expect(router.getPathname()).toBe("/"));
    await noJun();
    expect(screen.queryByText("Couldn't remove friend")).toBeNull();
  });

  it("stays where you went when a removal finishes late", async () => {
    let release = () => {};
    server.holdDelete = new Promise((r) => {
      release = r;
    });
    const router = await removeJun();
    await press("Remove");
    await act(async () => expoRouter.back());
    await go("/routines");
    await act(async () => release());
    await act(() => jest.advanceTimersByTimeAsync(1_000));
    expect(router.getPathname()).toBe("/routines");
  });

  it("compares two bodies and changes the range", async () => {
    server.workouts = [
      junsPush(),
      workout(
        "aa",
        ME,
        "Mine",
        50 * day,
        50 * day - 40,
        lift("ab", BENCH, set("ac", 80, 5, 50 * day - 10)),
      ),
    ];
    await open(`/compare/${JUN}`);
    await press("30 days", "radio");
    expect(await screen.findByLabelText("workouts: you 0, Jun 1")).toBeTruthy();
    await press("All time", "radio");
    expect(await screen.findByLabelText("workouts: you 1, Jun 1")).toBeTruthy();
    expect(
      screen.getByRole("button", {
        name: new RegExp(`^${BENCH}.*You're ahead`),
      }),
    ).toBeTruthy();
  });

  it("says when neither of you trained in the range", async () => {
    server.workouts = [];
    await open(`/compare/${MIRA}`);
    expect(await screen.findByText("Nobody trained")).toBeTruthy();
  });

  it("ranks everyone by workouts and by a lift you pick", async () => {
    await open("/leaderboards");
    expect(await screen.findByLabelText(/^1, Jun, 1 workouts/)).toBeTruthy();
    await press("Rank another exercise");
    await type("Search", "bench press medium");
    await press(`${BENCH}, Chest`);
    expect(await screen.findByLabelText(/^1, Jun, 60 kg/)).toBeTruthy();
    expect(screen.queryByLabelText(/^\d, Mira/)).toBeNull();
  });

  it("makes an invite link and a sign-up code and hands them to the share sheet", async () => {
    await open("/add-friend");
    await press("Make an invite link and share it");
    const link = `${SERVER_URL}/i/${INVITE_TOKEN}`;
    expect(await screen.findByLabelText(`Invite link ${link}`)).toBeTruthy();
    expect(screen.getByText("Works once. Expires in 7 days")).toBeTruthy();
    expect(Share.share).toHaveBeenCalledWith(
      expect.objectContaining({ url: link }),
    );
    await press(/^New to lite/, "radio");
    await press("Make a sign-up code and share it");
    expect(await screen.findByLabelText("Sign-up code LIFT-2026")).toBeTruthy();
    expect(Share.share).toHaveBeenLastCalledWith({
      message: expect.stringContaining("LIFT-2026"),
    });
  });

  it("accepts a pasted invite once, and refuses one that isn't", async () => {
    const router = await open("/add-friend");
    const paste = "Invite link or code a friend sent you";
    await type(paste, "nonsense");
    await press("Accept the invite");
    expect(server.calls.filter((c) => c.endsWith("/accept"))).toHaveLength(0);
    await type(paste, `${SERVER_URL}/i/${INVITE_TOKEN}`);
    await act(async () => {
      fireEvent(screen.getByLabelText(paste), "submitEditing");
    });
    expect(
      await screen.findByLabelText("You and Sam are friends now"),
    ).toBeTruthy();
    expect(server.calls.filter((c) => c.endsWith("/accept"))).toHaveLength(1);
    await press("Done");
    await waitFor(() => expect(router.getPathname()).toBe("/"));
    expect(await screen.findByRole("button", { name: /^Sam, / })).toBeTruthy();
    expect(
      rows("SELECT user_id FROM owners WHERE user_id=?", SAM),
    ).toHaveLength(1);
  });

  const invite = (at: string) =>
    `/invite?server=${encodeURIComponent(at)}&token=${INVITE_TOKEN}`;
  it("meets a friend from an invite link", async () => {
    const router = await open(invite(SERVER_URL));
    await pressTwice("Accept the friend invite");
    await waitFor(() => expect(router.getPathname()).toBe("/"));
    expect(server.calls.filter((c) => c.endsWith("/accept"))).toHaveLength(1);
    expect(
      await screen.findByRole("button", {
        name: "You and Sam are friends now. Dismiss",
      }),
    ).toBeTruthy();
  });

  it("stays where you went when an accept finishes late", async () => {
    let release = () => {};
    server.holdAccept = new Promise((r) => {
      release = r;
    });
    const router = await open();
    await go(invite(SERVER_URL));
    await press("Accept the friend invite");
    await act(async () => expoRouter.back());
    await go("/routines");
    await act(async () => release());
    await act(() => jest.advanceTimersByTimeAsync(1_000));
    expect(router.getPathname()).toBe("/routines");
  });

  it("refuses an invite for another server", async () => {
    const router = await open(invite("https://other.example.test"));
    expect(await screen.findByText("Another server")).toBeTruthy();
    await press("Your crew");
    await waitFor(() => expect(router.getPathname()).toBe("/"));
  });
});

describe("the crew without friends", () => {
  useTestApp();
  it("is you, your week and an empty spot to fill", async () => {
    const router = await open();
    expect(
      await screen.findByLabelText(/^Your crew\. You, rested\. Empty spot/),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Start a workout" }),
    ).toBeTruthy();
    await press("Empty spot. Add a friend");
    await press("Add a friend");
    await waitFor(() => expect(router.getPathname()).toBe("/add-friend"));
  });

  it("keeps working with the server gone", async () => {
    server.offline = true;
    const router = await open();
    await press(/^Can't reach the server\. Everything is saved/);
    await waitFor(() => expect(router.getPathname()).toBe("/settings"));
  });
});
