import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import {
  addComment,
  applyPullPageInTx,
  applyPushResponseInTx,
  createLocalWriter,
  createNodeSqliteDriver,
  deleteComment,
  displayReactionEmoji,
  MemorySyncStore,
  markInboxSeen,
  migrateSqliteSchema,
  type OutboxEntry,
  type PullComment,
  type PullOwner,
  type PullReaction,
  type PullResponse,
  type PullWorkout,
  type PushOpResult,
  REACTION_EMOJI,
  reactionId,
  readFriendCompare,
  readFriendNames,
  readGroupActivityLeaderboard,
  readGroupExerciseLeaderboard,
  readIncomingActivity,
  readPeopleNames,
  readRecentFriendActivity,
  readSelfHome,
  readSelfWorkouts,
  readWorkoutSocial,
  SQLITE_MIGRATIONS,
  SqliteSyncStore,
  type SyncStore,
  setWorkoutPrivate,
  toggleReaction,
  type Uuid,
  workoutReactionId,
} from "../index.ts";
import { inspectSqliteStore } from "./testing.ts";

const u = (n: number): Uuid =>
  `0193c8a1-0000-7000-8000-${n.toString(16).padStart(12, "0")}`;
const [BEN, ANA, CAL] = [u(1), u(2), u(3)];
const BENCH = u(0x99);
const NOW_MS = Date.parse("2026-12-20T12:00:00.000Z");
const at = (minutes: number) =>
  new Date(NOW_MS + minutes * 60_000).toISOString();

const owner = (userId: Uuid, displayName: string, self = false): PullOwner => ({
  userId,
  self,
  displayName,
  friendsSince: self ? null : at(-100_000),
});

function page(overrides: Partial<PullResponse>): PullResponse {
  return {
    serverTime: at(0),
    owners: [owner(CAL, "Cal", true), owner(BEN, "Ben")],
    profile: null,
    workouts: [],
    customExercises: [],
    routines: [],
    routineFolders: [],
    bodyWeights: [],
    people: [],
    deleted: [],
    cursor: "c",
    hasMore: false,
    reset: false,
    ...overrides,
  };
}

/** A finished workout with one done set. The set's ID is the workout's plus 2. */
function workout(
  n: number,
  ownerId: Uuid,
  extra: Partial<PullWorkout> = {},
): PullWorkout {
  return {
    id: u(n),
    ownerId,
    updatedAt: at(-60),
    title: `Workout ${n}`,
    notes: null,
    startedAt: at(-120),
    finishedAt: at(-60),
    routineId: null,
    source: "app",
    private: false,
    entries: [
      {
        id: u(n + 1),
        exerciseId: BENCH,
        position: 0,
        supersetGroup: null,
        restSeconds: null,
        sides: null,
        notes: null,
        sets: [
          {
            id: u(n + 2),
            position: 0,
            type: "normal",
            weightG: 100_000,
            reps: 5,
            durationS: null,
            distanceM: null,
            rpe: null,
            completedAt: at(-90),
            prKinds: [],
          },
        ],
      },
    ],
    reactions: [],
    comments: [],
    ...extra,
  };
}

const clap = (
  by: Uuid,
  workoutId: Uuid,
  extra: Partial<PullReaction> = {},
): PullReaction => ({
  id: extra.setId
    ? reactionId(by, extra.setId)
    : workoutReactionId(by, workoutId),
  ownerId: by,
  setId: null,
  emoji: "👏",
  updatedAt: at(-30),
  ...extra,
});

const said = (
  n: number,
  by: Uuid,
  text: string,
  minutes = -20,
): PullComment => ({ id: u(n), ownerId: by, text, createdAt: at(minutes) });

const applyPage = (store: SyncStore, p: PullResponse, wasNoCursor = false) =>
  store.transaction((tx) =>
    applyPullPageInTx(tx, p, {
      wasNoCursor,
      serverClockOffsetMs: 0,
      nowMs: 0,
      generateId: () => crypto.randomUUID(),
    }),
  );

async function openSqlite() {
  const raw = new DatabaseSync(":memory:");
  const db = createNodeSqliteDriver(raw);
  const store = await SqliteSyncStore.open(db);
  return { db, raw, store, inspect: inspectSqliteStore(store, raw) };
}

const calWriter = createLocalWriter({ ownerId: CAL, now: () => NOW_MS });

describe("displayReactionEmoji", () => {
  it("draws known emoji and unknown ones, and never text", () => {
    for (const e of REACTION_EMOJI) expect(displayReactionEmoji(e)).toBe(e);
    for (const e of ["🎉", "🫡", "👨‍👩‍👧", "⭐"])
      expect(displayReactionEmoji(e)).toBe(e);
    for (const e of ["", "nice", "👏nice", "1", " ", "\u200d", "🔥".repeat(9)])
      expect(displayReactionEmoji(e)).toBe("👏");
    expect(displayReactionEmoji(null)).toBe("👏");
  });

  it("keeps set and workout reaction IDs apart", () => {
    expect(workoutReactionId(ANA, u(5))).not.toBe(reactionId(ANA, u(5)));
    expect(workoutReactionId(ANA.toUpperCase(), u(5))).toBe(
      workoutReactionId(ANA, u(5)),
    );
  });
});

describe.each(["memory", "sqlite"] as const)("social rows on %s", (kind) => {
  async function open() {
    if (kind === "memory") {
      const store = new MemorySyncStore();
      return { store: store as SyncStore, inspect: store };
    }
    const { store, inspect } = await openSqlite();
    return { store: store as SyncStore, inspect };
  }

  it("keeps rows and names of people who aren't friends, and drops both with the workout", async () => {
    const { store, inspect } = await open();
    const w = workout(0x100, BEN, {
      reactions: [
        clap(ANA, u(0x100), { emoji: "🔥" }),
        clap(ANA, u(0x100), { setId: u(0x102) }),
      ],
      comments: [said(0x110, ANA, "Strong")],
    });
    const people = [{ userId: ANA, displayName: "Ana" }];
    await applyPage(store, page({ workouts: [w], people }), true);
    // Every page prunes by owner. Ana isn't one, but Ben is.
    await applyPage(store, page({}));
    expect(inspect.listReactions()).toHaveLength(2);
    expect(inspect.listComments().map((c) => c.text)).toEqual(["Strong"]);
    expect(inspect.getPeople()).toEqual({ [ANA]: "Ana" });

    // Ben makes it private.
    await applyPage(
      store,
      page({ deleted: [{ entity: "workout", id: w.id, ownerId: BEN }] }),
    );
    expect(inspect.listWorkouts()).toEqual([]);
    expect(inspect.listReactions()).toEqual([]);
    expect(inspect.listComments()).toEqual([]);
    expect(inspect.getPeople()).toEqual({});

    // And shows it again, then unfriends Cal.
    await applyPage(store, page({ workouts: [w], people }));
    expect(inspect.listReactions()).toHaveLength(2);
    await applyPage(store, page({ owners: [owner(CAL, "Cal", true)] }));
    expect(inspect.listReactions()).toEqual([]);
    expect(inspect.listComments()).toEqual([]);
    expect(inspect.getPeople()).toEqual({});
  });

  it("replaces reactions and comments with the server's copy, except where ops are pending", async () => {
    const { store, inspect } = await open();
    const id = u(0x100);
    const mine = clap(CAL, id);
    const base = workout(0x100, BEN, {
      reactions: [mine, clap(ANA, id)],
      comments: [said(0x110, CAL, "mine"), said(0x111, ANA, "hers")],
    });
    await applyPage(store, page({ workouts: [base] }), true);
    await store.transaction(async (tx) => {
      await toggleReaction(tx, calWriter, {
        ownerId: CAL,
        targetOwnerId: BEN,
        workoutId: id,
        emoji: "🔥",
      });
      await deleteComment(tx, calWriter, u(0x110));
      await addComment(tx, calWriter, {
        id: u(0x112),
        workoutId: id,
        text: "  new ",
      });
    });
    // The page was made before those three got there. Ana's are gone.
    await applyPage(
      store,
      page({
        workouts: [
          { ...base, reactions: [mine], comments: [said(0x110, CAL, "mine")] },
        ],
      }),
    );
    expect(inspect.listReactions().map((r) => [r.ownerId, r.emoji])).toEqual([
      [CAL, "🔥"],
    ]);
    expect(inspect.listComments().map((c) => c.text)).toEqual(["new"]);

    // A pending comment doesn't keep a friend's workout alive.
    await applyPage(
      store,
      page({ deleted: [{ entity: "workout", id, ownerId: BEN }] }),
    );
    expect(inspect.listWorkouts()).toEqual([]);
    expect(inspect.listComments()).toEqual([]);
  });

  it("drops a friend's old rows when the friendship is a new one", async () => {
    const { store, inspect } = await open();
    await applyPage(
      store,
      page({ workouts: [workout(0x100, BEN), workout(0x200, BEN)] }),
      true,
    );
    const again = { ...owner(BEN, "Ben"), friendsSince: at(-1) };
    // Only 0x200 is still visible. Nobody said 0x100 went away.
    await applyPage(
      store,
      page({
        owners: [owner(CAL, "Cal", true), again],
        workouts: [workout(0x200, BEN)],
        hasMore: true,
      }),
    );
    expect(inspect.listWorkouts().map((w) => w.id)).toEqual([u(0x200)]);
    // The next page of the same friendship keeps what the first one brought.
    await applyPage(store, page({ owners: [owner(CAL, "Cal", true), again] }));
    expect(inspect.listWorkouts().map((w) => w.id)).toEqual([u(0x200)]);
  });

  it("taps: add, switch, remove, add back, with one row per target", async () => {
    const { store, inspect } = await open();
    await applyPage(store, page({ workouts: [workout(0x100, BEN)] }), true);
    const target = { ownerId: CAL, targetOwnerId: BEN, workoutId: u(0x100) };
    const tap = (extra: object = {}) =>
      store.transaction((tx) =>
        toggleReaction(tx, calWriter, { ...target, ...extra }),
      );
    expect(await tap({ emoji: "🔥" })).toMatchObject({ reacted: true });
    expect(await tap({ emoji: "💪" })).toMatchObject({
      reacted: true,
      emoji: "💪",
    });
    expect(await tap({ emoji: "💪" })).toMatchObject({ reacted: false });
    expect(await tap()).toMatchObject({ reacted: true, emoji: "👏" });
    expect(await tap()).toMatchObject({ reacted: false });
    await tap({ setId: u(0x102) });
    expect(inspect.listReactions()).toHaveLength(2);
    expect(inspect.getOutbox().map((o) => o.fields)).toEqual([
      { workoutId: u(0x100), emoji: "🔥", removed: false },
      { emoji: "💪" },
      { removed: true },
      { emoji: "👏", removed: false },
      { removed: true },
      { workoutId: u(0x100), setId: u(0x102), emoji: "👏", removed: false },
    ]);
  });

  it("checks comments before queueing them", async () => {
    const { store, inspect } = await open();
    await applyPage(
      store,
      page({
        workouts: [
          workout(0x100, BEN, { comments: [said(0x110, ANA, "hers")] }),
          workout(0x200, CAL, {
            private: true,
            comments: [said(0x210, BEN, "old")],
          }),
        ],
      }),
      true,
    );
    const add = (workoutId: Uuid, text: string) =>
      store.transaction((tx) => addComment(tx, calWriter, { workoutId, text }));
    await expect(add(u(0x100), " \n ")).rejects.toThrow(/not blank/);
    await expect(add(u(0x100), "é".repeat(501))).rejects.toThrow(/500/);
    await expect(add(u(0x200), "hi")).rejects.toThrow(/private/);
    await expect(add(u(0x999), "hi")).rejects.toThrow(/not found/);
    await add(u(0x100), "🔥".repeat(500));
    // Someone else's comment: not on their workout, but fine on your own.
    const remove = (id: Uuid) =>
      store.transaction((tx) => deleteComment(tx, calWriter, id));
    await expect(remove(u(0x110))).rejects.toThrow(/another user/);
    await remove(u(0x210));
    expect(inspect.getOutbox().map((o) => `${o.entity} ${o.kind}`)).toEqual([
      "comment upsert",
      "comment delete",
    ]);
  });

  it("sends hiding first, and never a visible create for a workout hidden before it went out", async () => {
    const { store, inspect } = await open();
    const steps: string[] = [];
    const show = (o: OutboxEntry) =>
      `${o.entity}${o.fields?.title ? " create" : ""}${
        o.fields && "private" in o.fields ? ` private=${o.fields.private}` : ""
      }`;
    // Already on the server: only the patch jumps ahead of the queued sets.
    await applyPage(store, page({ workouts: [workout(0x100, CAL)] }), true);
    await store.transaction(async (tx) => {
      await calWriter.patchSet(tx, u(0x102), { reps: 6 });
      await setWorkoutPrivate(tx, calWriter, u(0x100), true);
    });
    steps.push(...inspect.getOutbox().map(show));
    expect(steps).toEqual(["workout private=true", "set"]);

    // Shown and hidden again before anything was sent.
    await store.transaction(async (tx) => {
      await setWorkoutPrivate(tx, calWriter, u(0x100), false);
      await setWorkoutPrivate(tx, calWriter, u(0x100), true);
    });
    expect(inspect.getOutbox().map(show)).toEqual([
      "workout private=true",
      "workout private=true",
      "set",
      "workout private=true",
    ]);

    // Logged offline, then hidden.
    const offline = await open();
    await offline.store.transaction(async (tx) => {
      await calWriter.createWorkout(tx, u(0x300), {
        title: "Offline",
        startedAt: at(-10),
      });
      await calWriter.createEntry(tx, u(0x301), {
        workoutId: u(0x300),
        exerciseId: BENCH,
        position: 0,
      });
      await calWriter.patchWorkout(tx, u(0x300), {
        title: "Renamed",
        private: true,
      });
    });
    const out = offline.inspect.getOutbox();
    expect(out.map(show)).toEqual([
      "workout create private=true",
      "workout private=true",
      "exerciseEntry",
      "workout create", // the rename
    ]);
    expect(out[0]?.fields).toMatchObject({ title: "Offline", private: true });
    expect(new Set(out.map((o) => o.opId)).size).toBe(4);
    expect(offline.inspect.listWorkouts()[0]).toMatchObject({
      title: "Renamed",
      private: true,
    });
    // Seqs still decide the order for what's added later.
    await offline.store.transaction((tx) =>
      calWriter.patchWorkout(tx, u(0x300), { notes: "x" }),
    );
    expect(offline.inspect.getOutbox().at(-1)?.fields).toEqual({ notes: "x" });
  });

  it("keeps a pending private flag when a page says otherwise", async () => {
    const { store, inspect } = await open();
    await applyPage(store, page({ workouts: [workout(0x100, CAL)] }), true);
    await store.transaction((tx) =>
      setWorkoutPrivate(tx, calWriter, u(0x100), true),
    );
    await applyPage(store, page({ workouts: [workout(0x100, CAL)] }));
    expect(inspect.listWorkouts()[0]?.private).toBe(true);
  });

  it("hands a refused comment back, and drops a refused reaction quietly", async () => {
    const { store, inspect } = await open();
    await applyPage(store, page({ workouts: [workout(0x100, BEN)] }), true);
    await store.transaction(async (tx) => {
      await addComment(tx, calWriter, { workoutId: u(0x100), text: "Nice" });
      await toggleReaction(tx, calWriter, {
        ownerId: CAL,
        targetOwnerId: BEN,
        workoutId: u(0x100),
      });
    });
    const sent = inspect.getOutbox();
    const outcome = await store.transaction((tx) =>
      applyPushResponseInTx(
        tx,
        sent,
        {
          rev: 1,
          results: sent.map(
            (o): PushOpResult => ({
              opId: o.opId,
              status: "rejected",
              code: "forbidden",
              message: "workout is not available",
              current: null,
            }),
          ),
        },
        { selfUserId: CAL, nowMs: NOW_MS, generateId: () => u(0x900) },
      ),
    );
    expect(outcome.notices).toEqual([
      { type: "commentNotPosted", workoutId: u(0x100), text: "Nice" },
    ]);
    expect(outcome.syncErrorCount).toBe(0);
    expect(inspect.listComments()).toEqual([]);
    expect(inspect.listReactions()).toEqual([]);
    expect(inspect.getOutbox()).toEqual([]);
  });

  it("drops a refused reaction and the change after it without a sync error", async () => {
    const { store, inspect } = await open();
    await applyPage(store, page({ workouts: [workout(0x100, BEN)] }), true);
    const tap = { ownerId: CAL, targetOwnerId: BEN, workoutId: u(0x100) };
    await store.transaction(async (tx) => {
      await toggleReaction(tx, calWriter, tap);
      await toggleReaction(tx, calWriter, { ...tap, emoji: "🔥" });
    });
    const sent = inspect.getOutbox();
    expect(sent).toHaveLength(2);
    const outcome = await store.transaction((tx) =>
      applyPushResponseInTx(
        tx,
        sent,
        {
          rev: 1,
          results: sent.map(
            (o, i): PushOpResult => ({
              opId: o.opId,
              status: "rejected",
              code: i === 0 ? "forbidden" : "not_found",
              message: "refused",
              current: null,
            }),
          ),
        },
        { selfUserId: CAL, nowMs: NOW_MS, generateId: () => u(0x900) },
      ),
    );
    expect(outcome.syncErrorCount).toBe(0);
    expect(inspect.listReactions()).toEqual([]);
    expect(inspect.getOutbox()).toEqual([]);
  });

  it("still takes a reaction back after the server refused a change to it", async () => {
    const { store, inspect } = await open();
    await applyPage(
      store,
      page({
        workouts: [workout(0x100, BEN, { reactions: [clap(CAL, u(0x100))] })],
      }),
      true,
    );
    const tap = { ownerId: CAL, targetOwnerId: BEN, workoutId: u(0x100) };
    await store.transaction((tx) =>
      toggleReaction(tx, calWriter, { ...tap, emoji: "🔥" }),
    );
    const sent = inspect.getOutbox();
    // Taken back while that push is out.
    await store.transaction((tx) =>
      toggleReaction(tx, calWriter, { ...tap, emoji: "🔥" }),
    );
    await store.transaction((tx) =>
      applyPushResponseInTx(
        tx,
        sent,
        {
          rev: 1,
          results: sent.map(
            (o): PushOpResult => ({
              opId: o.opId,
              status: "rejected",
              code: "forbidden",
              message: "workout is not available",
              current: null,
            }),
          ),
        },
        { selfUserId: CAL, nowMs: NOW_MS, generateId: () => u(0x900) },
      ),
    );
    expect(inspect.listReactions()).toEqual([]);
    expect(inspect.getOutbox().map((o) => o.fields)).toEqual([
      { removed: true },
    ]);
  });

  it("hands back a comment still in the outbox when its workout turns out to be deleted", async () => {
    const { store, inspect } = await open();
    await applyPage(store, page({ workouts: [workout(0x100, CAL)] }), true);
    await store.transaction(async (tx) => {
      await calWriter.patchWorkout(tx, u(0x100), { notes: "x" });
      await addComment(tx, calWriter, { workoutId: u(0x100), text: "Nice" });
      const gone = await addComment(tx, calWriter, {
        workoutId: u(0x100),
        text: "Never mind",
      });
      await deleteComment(tx, calWriter, gone.id);
    });
    // Only the edit made it into the first batch.
    const [edit] = inspect.getOutbox();
    if (!edit) throw new Error("no edit queued");
    const outcome = await store.transaction((tx) =>
      applyPushResponseInTx(
        tx,
        [edit],
        {
          rev: 1,
          results: [
            {
              opId: edit.opId,
              status: "rejected",
              code: "deleted",
              deletedEntity: "workout",
              deletedId: u(0x100),
              message: "workout is deleted",
              current: null,
            },
          ],
        },
        { selfUserId: CAL, nowMs: NOW_MS, generateId: () => u(0x900) },
      ),
    );
    expect(outcome.notices).toEqual([
      { type: "workoutDeletedElsewhere", workoutId: u(0x100) },
      { type: "commentNotPosted", workoutId: u(0x100), text: "Nice" },
    ]);
    expect(inspect.listComments()).toEqual([]);
    expect(inspect.getOutbox()).toEqual([]);
  });

  it.each([1, 2])(
    "doesn't hand back a refused comment its author deleted, with %i of its 2 ops sent",
    async (sentCount) => {
      const { store, inspect } = await open();
      await applyPage(store, page({ workouts: [workout(0x100, BEN)] }), true);
      await store.transaction(async (tx) => {
        const { id } = await addComment(tx, calWriter, {
          workoutId: u(0x100),
          text: "Never mind",
        });
        await deleteComment(tx, calWriter, id);
      });
      expect(inspect.getOutbox()).toHaveLength(2);
      const sent = inspect.getOutbox().slice(0, sentCount);
      const outcome = await store.transaction((tx) =>
        applyPushResponseInTx(
          tx,
          sent,
          {
            rev: 1,
            results: sent.map(
              (o): PushOpResult => ({
                opId: o.opId,
                status: "rejected",
                code: "forbidden",
                message: "workout is not available",
                current: null,
              }),
            ),
          },
          { selfUserId: CAL, nowMs: NOW_MS, generateId: () => u(0x900) },
        ),
      );
      expect(outcome.notices).toEqual([]);
      expect(outcome.syncErrorCount).toBe(0);
      expect(inspect.getOutbox()).toEqual([]);
    },
  );

  it("keeps a comment the server refused to delete", async () => {
    const { store, inspect } = await open();
    const theirs = workout(0x100, BEN, {
      comments: [said(0x110, BEN, "mine", -20)],
    });
    await applyPage(store, page({ workouts: [theirs] }), true);
    // deleteComment refuses this, so queue it by hand.
    await store.transaction((tx) =>
      tx.appendOutbox({
        opId: u(0x800),
        entity: "comment",
        rowId: u(0x110),
        kind: "delete",
        fields: null,
        parentWorkoutId: null,
        parentEntryId: null,
        createdAt: NOW_MS,
      }),
    );
    const outcome = await store.transaction((tx) =>
      applyPushResponseInTx(
        tx,
        inspect.getOutbox(),
        {
          rev: 1,
          results: [
            {
              opId: u(0x800),
              status: "rejected",
              code: "forbidden",
              message: "not your comment",
              current: null,
            },
          ],
        },
        { selfUserId: CAL, nowMs: NOW_MS, generateId: () => u(0x900) },
      ),
    );
    expect(outcome.notices).toEqual([]);
    expect(inspect.listComments().map((c) => c.id)).toEqual([u(0x110)]);
    expect(inspect.getOutbox()).toEqual([]);
  });

  it("starts with nothing unread, then only what's new", async () => {
    const { store, inspect } = await open();
    const old = workout(0x100, CAL, {
      reactions: [clap(BEN, u(0x100))],
      comments: [said(0x110, BEN, "first", -20)],
    });
    await applyPage(store, page({ workouts: [old], hasMore: true }), true);
    expect(inspect.getMetadata().activitySeenMs).toBeNull();
    await applyPage(store, page({}));
    expect(inspect.getMetadata().activitySeenMs).toBe(NOW_MS);
    // A later full resync doesn't touch it, and it never moves back.
    await applyPage(store, page({ workouts: [old], reset: true }), true);
    expect(inspect.getMetadata().activitySeenMs).toBe(NOW_MS);
  });
});

describe("social reads", () => {
  async function seeded() {
    const s = await openSqlite();
    // Seen through Cal's phone. Ana is Ben's friend, not Cal's.
    await applyPage(
      s.store,
      page({
        people: [{ userId: ANA, displayName: "Ana" }],
        workouts: [
          workout(0x100, BEN, {
            reactions: [
              clap(ANA, u(0x100), { emoji: "🔥", updatedAt: at(-40) }),
              clap(CAL, u(0x100), { emoji: "future" }),
              clap(ANA, u(0x100), { setId: u(0x102), updatedAt: at(-20) }),
              clap(ANA, u(0x100), { setId: u(0x1ff) }), // not in this copy
            ],
            comments: [said(0x111, CAL, "b", -10), said(0x110, ANA, "a", -20)],
          }),
          workout(0x200, CAL),
          workout(0x300, CAL, { private: true, startedAt: at(-200) }),
        ],
      }),
      true,
    );
    return s;
  }

  it("lists a workout's reactions and comments with names", async () => {
    const { store } = await seeded();
    const view = await store.getWorkoutSocial({
      workoutId: u(0x100),
      viewerId: CAL,
    });
    expect(
      view?.reactions.map((r) => [r.displayName, r.emoji, r.setId !== null]),
    ).toEqual([
      ["Ana", "🔥", false],
      ["Cal", "👏", false],
      ["Ana", "👏", true],
    ]);
    expect(view).toMatchObject({ myReaction: "👏", isOwnWorkout: false });
    expect(
      view?.comments.map((c) => [c.displayName, c.text, c.canDelete]),
    ).toEqual([
      ["Ana", "a", false],
      ["Cal", "b", true],
    ]);
    expect(
      await store.getWorkoutSocial({ workoutId: u(0x999), viewerId: CAL }),
    ).toBeNull();
  });

  it("orders set and workout reactions together, unsent ones last", async () => {
    const { store } = await openSqlite();
    const id = u(0x100);
    const w = workout(0x100, BEN, {
      reactions: [
        clap(ANA, id, { updatedAt: at(-10) }),
        clap(ANA, id, { setId: u(0x102), updatedAt: at(-40) }),
      ],
    });
    await applyPage(store, page({ workouts: [w] }), true);
    await store.transaction((tx) =>
      toggleReaction(tx, calWriter, {
        ownerId: CAL,
        targetOwnerId: BEN,
        workoutId: id,
      }),
    );
    const view = await store.getWorkoutSocial({ workoutId: id, viewerId: CAL });
    expect(view?.reactions.map((r) => [r.authorId, r.setId])).toEqual([
      [ANA, u(0x102)],
      [ANA, null],
      [CAL, null],
    ]);
  });

  it("counts them on summaries, and never treats an author as a friend", async () => {
    const { store, db } = await seeded();
    const recent = await readRecentFriendActivity(db, { nowMs: NOW_MS });
    expect(recent.items).toHaveLength(1);
    expect(recent.items[0]?.summary).toMatchObject({
      reactionCount: 3,
      commentCount: 2,
    });
    expect(recent.items[0]?.summary.workoutReactions).toHaveLength(2);
    expect(recent.ownerNames[ANA]).toBe("Ana");
    const overview = await store.getFriendsOverview({ nowMs: NOW_MS });
    expect(overview.friends.map((f) => f.owner.userId)).toEqual([BEN]);
    expect(overview.friends[0]?.lastWorkout).toMatchObject({
      reactionCount: 3,
      commentCount: 2,
    });
    const board = await readGroupActivityLeaderboard(db, { nowMs: NOW_MS });
    expect(board.entries.map((e) => e.owner.userId).sort()).toEqual([BEN, CAL]);
    // An alert may come from someone who isn't a friend, so their name counts there.
    expect(await readFriendNames(db)).not.toHaveProperty(ANA);
    expect(await readPeopleNames(db)).toMatchObject({
      [ANA]: "Ana",
      [BEN]: "Ben",
    });
  });

  it("counts private workouts in your own history and not on shared boards", async () => {
    const { db } = await seeded();
    const home = await readSelfHome(db, { ownerId: CAL, nowMs: NOW_MS });
    expect(home.stats).toMatchObject({
      totalWorkouts: 2,
      totalCompletedSets: 2,
      totalVolumeG: 1_000_000,
    });
    const mine = await readSelfWorkouts(db, { ownerId: CAL });
    expect(mine.workouts.map((w) => w.private)).toEqual([false, true]);

    const activity = await readGroupActivityLeaderboard(db, { nowMs: NOW_MS });
    const cal = activity.entries.find((e) => e.owner.userId === CAL);
    expect(cal).toMatchObject({
      workoutCount: 1,
      totalSets: 1,
      totalVolumeG: 500_000,
    });
    for (const range of ["all", "30d"] as const) {
      const lifts = await readGroupExerciseLeaderboard(db, {
        exerciseId: BENCH,
        nowMs: NOW_MS,
        range,
      });
      expect(lifts.entries.map((e) => e.completedSetCount)).toEqual([1, 1]);
      const compare = await readFriendCompare(db, {
        selfId: CAL,
        friendId: BEN,
        nowMs: NOW_MS,
        range,
      });
      expect(JSON.stringify(compare)).toContain('"workoutCount":1');
      expect(JSON.stringify(compare)).not.toContain('"workoutCount":2');
    }
  });

  it("merges incoming reactions and comments, newest first, with unread state", async () => {
    const { store } = await openSqlite();
    const mine = workout(0x100, CAL, {
      reactions: [
        clap(BEN, u(0x100), { emoji: "💪", updatedAt: at(-30) }),
        clap(CAL, u(0x100)), // can't happen, but must not show
      ],
      comments: [said(0x110, BEN, "first", -20), said(0x111, CAL, "thanks")],
    });
    // A weighted carry, so the set has a time and a distance too.
    const carry = mine.entries[0]?.sets[0];
    if (!carry) throw new Error("fixture");
    Object.assign(carry, { durationS: 95, distanceM: 40 });
    await applyPage(
      store,
      page({ workouts: [mine], serverTime: at(-10) }),
      true,
    );
    const read = (limit?: number) =>
      store.getIncomingActivity({ ownerId: CAL, limit });
    expect(await read()).toMatchObject({ unreadCount: 0 });

    const more = {
      ...mine,
      reactions: [
        ...mine.reactions,
        clap(BEN, u(0x100), { setId: u(0x102), updatedAt: at(-5) }),
      ],
      comments: [...mine.comments, said(0x112, BEN, "second", -1)],
    };
    await applyPage(store, page({ workouts: [more] }));
    const list = await read();
    expect(
      list.items.map((i) => [
        i.kind,
        i.kind === "comment" ? i.text : i.emoji,
        i.unread,
      ]),
    ).toEqual([
      ["comment", "second", true],
      ["reaction", "👏", true],
      ["comment", "first", false],
      ["reaction", "💪", false],
    ]);
    expect(list.items[1]).toMatchObject({
      displayName: "Ben",
      set: {
        id: u(0x102),
        weightG: 100_000,
        reps: 5,
        durationS: 95,
        distanceM: 40,
      },
    });
    expect((await read(1)).unreadCount).toBe(2);

    await store.transaction((tx) =>
      markInboxSeen(tx, calWriter, list.newestMs ?? 0),
    );
    expect((await read()).unreadCount).toBe(0);
  });

  it("filters uncompleted, missing-set, removed, and foreign-workout reactions, ties by id DESC, and leaves unknown names null", async () => {
    const { store } = await openSqlite();
    const mine = workout(0x200, CAL);
    const friendWorkout = workout(0x210, BEN);
    const setDone = mine.entries[0]?.sets[0]?.id as Uuid;
    const setOpen = u(0x209);
    const setMissing = u(0x20a);
    const stranger = u(0x999);
    const rTieHigh = u(0x222);
    const rTieLow = u(0x221);

    await applyPage(
      store,
      page({ workouts: [mine, friendWorkout], serverTime: at(-10) }),
      true,
    );
    await store.transaction(async (tx) => {
      await tx.upsertSet({
        id: setOpen,
        ownerId: CAL,
        workoutId: mine.id,
        entryId: mine.entries[0]?.id as Uuid,
        position: 1,
        type: "normal",
        weightG: 100_000,
        reps: 5,
        durationS: null,
        distanceM: null,
        rpe: null,
        completedAt: null,
        side: null,
        otherWeightG: null,
        otherReps: null,
        otherCompletedAt: null,
        prKinds: [],
        syncError: false,
      });
      const base = {
        targetOwnerId: CAL,
        workoutId: mine.id,
        setId: setDone,
        emoji: "👏",
        updatedAt: at(-2),
        removed: false,
        syncError: false,
      };
      await tx.upsertReaction({ ...base, id: rTieLow, ownerId: BEN });
      await tx.upsertReaction({ ...base, id: rTieHigh, ownerId: stranger });
      // Filtered out: uncompleted set, missing set, removed, foreign workout.
      await tx.upsertReaction({
        ...base,
        id: u(0x223),
        ownerId: BEN,
        setId: setOpen,
      });
      await tx.upsertReaction({
        ...base,
        id: u(0x224),
        ownerId: BEN,
        setId: setMissing,
      });
      await tx.upsertReaction({
        ...base,
        id: u(0x225),
        ownerId: BEN,
        removed: true,
      });
      await tx.upsertReaction({
        ...base,
        id: u(0x226),
        ownerId: BEN,
        workoutId: friendWorkout.id,
        setId: friendWorkout.entries[0]?.sets[0]?.id as Uuid,
      });
    });

    const activity = await store.getIncomingActivity({ ownerId: CAL });
    expect(activity.items.map((i) => [i.id, i.displayName])).toEqual([
      [rTieHigh, null],
      [rTieLow, "Ben"],
    ]);
    expect(activity.unreadCount).toBe(2);
  });

  it("reads through indexes only", async () => {
    const { raw, db } = await seeded();
    const statements: string[] = [];
    const spy = {
      ...db,
      get: ((sql: string, params?: never) => {
        statements.push(sql);
        return db.get(sql, params);
      }) as typeof db.get,
      all: ((sql: string, params?: never) => {
        statements.push(sql);
        return db.all(sql, params);
      }) as typeof db.all,
    };
    await readWorkoutSocial(spy, { workoutId: u(0x100), viewerId: CAL });
    await readIncomingActivity(spy, { ownerId: CAL });
    expect(statements.length).toBeGreaterThan(6);
    for (const sql of statements) {
      const plan = raw.prepare(`EXPLAIN QUERY PLAN ${sql}`).all() as {
        detail: string;
      }[];
      for (const { detail } of plan) {
        if (/^SCAN (owners|people|sync_meta|CONSTANT)/.test(detail)) continue;
        expect(detail, sql).not.toMatch(/^SCAN/);
        if (sql.includes("reactions_target_active")) {
          expect(detail, sql).not.toContain("TEMP B-TREE FOR ORDER BY");
        }
      }
    }
  });
});

describe("migration to v6", () => {
  it("keeps set reactions as claps and files them under the workout's owner", async () => {
    const raw = new DatabaseSync(":memory:");
    const db = createNodeSqliteDriver(raw);
    await migrateSqliteSchema(db, SQLITE_MIGRATIONS.slice(0, 5));
    raw.exec(`
      INSERT INTO workouts (id, owner_id, title, started_at, source) VALUES ('w', '${BEN}', 'Push', '${at(0)}', 'app');
      INSERT INTO reactions (id, owner_id, target_owner_id, updated_at, updated_at_ms, workout_id, set_id, removed) VALUES
        ('r1', '${CAL}', NULL, NULL, NULL, 'w', 's1', 0),
        ('r2', '${CAL}', '${BEN}', '${at(0)}', 5, 'w', 's2', 1);`);
    const store = await SqliteSyncStore.open(db);
    const inspect = inspectSqliteStore(store, raw);
    expect(
      inspect
        .listReactions()
        .map((r) => [r.id, r.targetOwnerId, r.emoji, r.setId, r.removed]),
    ).toEqual([
      ["r1", BEN, "👏", "s1", false],
      ["r2", BEN, "👏", "s2", true],
    ]);
    expect(inspect.listWorkouts()[0]?.private).toBe(false);
    await store.transaction((tx) => tx.deleteRowsNotOwnedBy(new Set([CAL])));
    expect(inspect.listReactions()).toEqual([]);
  });
});
