import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import {
  applyPullPageInTx,
  clearInboxItem,
  createLocalWriter,
  createNodeSqliteDriver,
  type InboxItem,
  markInboxSeen,
  type PullComment,
  type PullOwner,
  type PullResponse,
  type PullWorkout,
  readInbox,
  readInboxUnreadCount,
  SqliteSyncStore,
  type Uuid,
  workoutReactionId,
} from "../index.ts";

const u = (n: number): Uuid =>
  `0193c8a1-0000-7000-8000-${n.toString(16).padStart(12, "0")}`;
const [BEN, ANA, CAL, DEE] = [u(1), u(2), u(3), u(4)];
// Noon on the phone too, whatever zone the tests run in.
const NOW_MS = new Date(2026, 11, 20, 12).getTime();
const HOUR = 3_600_000;
let ids = 0x9000;
const at = (hours: number) => new Date(NOW_MS + hours * HOUR).toISOString();
const writer = createLocalWriter({ ownerId: CAL, now: () => NOW_MS });

const owners: PullOwner[] = [
  { userId: CAL, self: true, displayName: "Cal", friendsSince: null },
  {
    userId: BEN,
    self: false,
    displayName: "Ben",
    friendsSince: at(-20),
    invited: true,
  },
  // Ana's invite, which Cal accepted, and one who accepted Cal's long ago.
  {
    userId: ANA,
    self: false,
    displayName: "Ana",
    friendsSince: at(-10),
    invited: false,
  },
  {
    userId: DEE,
    self: false,
    displayName: "Dee",
    friendsSince: at(-31 * 24),
    invited: true,
  },
];

function workout(
  n: number,
  ownerId: Uuid,
  hours: number,
  extra: Partial<PullWorkout> & { pr?: boolean } = {},
): PullWorkout {
  const { pr = false, ...rest } = extra;
  return {
    id: u(n),
    ownerId,
    updatedAt: at(hours),
    title: `Workout ${n}`,
    notes: null,
    startedAt: at(hours - 1),
    finishedAt: at(hours),
    routineId: null,
    source: "app",
    private: false,
    entries: [
      {
        id: u(n + 1),
        exerciseId: u(0x99),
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
            completedAt: at(hours),
            prKinds: pr ? ["weight"] : [],
          },
        ],
      },
    ],
    reactions: [],
    comments: [],
    ...rest,
  };
}

const clap = (by: Uuid, n: number, hours: number) => ({
  id: workoutReactionId(by, u(n)),
  ownerId: by,
  setId: null,
  emoji: "👏" as const,
  updatedAt: at(hours),
});
const said = (
  n: number,
  by: Uuid,
  text: string,
  hours: number,
): PullComment => ({
  id: u(n),
  ownerId: by,
  text,
  createdAt: at(hours),
});

async function open(workouts: PullWorkout[], seenHours: number | null = -48) {
  const raw = new DatabaseSync(":memory:");
  const db = createNodeSqliteDriver(raw);
  const store = await SqliteSyncStore.open(db);
  if (seenHours !== null)
    await store.transaction((tx) =>
      tx.setMetadata({ activitySeenMs: NOW_MS + seenHours * HOUR }),
    );
  const apply = (more: Partial<PullResponse>) =>
    store.transaction((tx) =>
      applyPullPageInTx(
        tx,
        {
          serverTime: at(0),
          owners,
          profile: null,
          workouts: [],
          customExercises: [],
          routines: [],
          routineFolders: [],
          bodyWeights: [],
          inboxMarks: [],
          people: [],
          deleted: [],
          cursor: "c",
          hasMore: false,
          reset: false,
          ...more,
        },
        {
          wasNoCursor: false,
          serverClockOffsetMs: 0,
          nowMs: NOW_MS,
          generateId: () => u(++ids),
        },
      ),
    );
  await apply({ workouts });
  const options = { ownerId: CAL, nowMs: NOW_MS };
  return {
    raw,
    db,
    store,
    apply,
    inbox: () => readInbox(db, options),
    count: () => readInboxUnreadCount(db, options),
    clear: (item: InboxItem | undefined) => {
      if (!item) throw new Error("nothing to clear");
      return store.transaction((tx) => clearInboxItem(tx, writer, item));
    },
  };
}

const brief = (items: InboxItem[]) => items.map((i) => [i.key, i.unread]);

describe("the notification list", () => {
  const legs = workout(0x100, CAL, -30, {
    pr: true,
    reactions: [clap(ANA, 0x100, -2), clap(BEN, 0x100, -5)],
    comments: [said(0x110, BEN, "Nice", -3), said(0x111, CAL, "Thanks", -1)],
  });
  const bens = workout(0x200, BEN, -40, {
    pr: true,
    comments: [
      said(0x210, ANA, "before you", -9),
      said(0x211, CAL, "yours", -8),
      said(0x212, BEN, "thanks", -7),
      said(0x213, ANA, "and me", -6),
    ],
  });
  // Two at once: the ID says who was first, like on the server.
  const tie = workout(0x400, BEN, -40, {
    comments: [
      said(0x410, ANA, "just before", -5),
      said(0x411, CAL, "me too", -5),
      said(0x412, DEE, "just after", -5),
    ],
  });
  // Cal said nothing here.
  const anas = workout(0x300, ANA, -50, {
    comments: [said(0x310, BEN, "hi", -4)],
  });

  it("puts everything on one workout together, newest first", async () => {
    const { inbox, count } = await open([legs, bens, anas]);
    const { items, unreadCount, newestMs } = await inbox();
    expect(brief(items)).toEqual([
      [`cheer:${u(0x100)}`, true],
      [`answer:${u(0x200)}`, true],
      [`joined:${BEN}`, true],
      [`yourPr:${u(0x100)}`, false],
      [`friendPr:${u(0x200)}`, false],
    ]);
    expect(unreadCount).toBe(3);
    expect(await count()).toBe(3);
    expect(newestMs).toBe(NOW_MS - 2 * HOUR);

    const [cheer, answer, , mine, theirs] = items;
    expect(
      cheer?.kind === "cheer" &&
        cheer.activity.map((a) => [a.displayName, a.kind]),
    ).toEqual([
      ["Ana", "reaction"],
      ["Ben", "comment"],
      ["Ben", "reaction"],
    ]);
    expect(
      answer?.kind === "answer" &&
        answer.comments.map((c) => [c.displayName, c.text]),
    ).toEqual([
      ["Ana", "and me"],
      ["Ben", "thanks"],
    ]);
    expect(mine).toMatchObject({ prCount: 1, workoutTitle: "Workout 256" });
    expect(theirs).toMatchObject({
      displayName: "Ben",
      set: { weightG: 100_000, reps: 5 },
    });
  });

  it("goes by the ID when two comments came at once", async () => {
    const { inbox } = await open([tie]);
    const answer = (await inbox()).items.find((i) => i.kind === "answer");
    expect(answer?.kind === "answer" && answer.comments).toMatchObject([
      { text: "just after" },
    ]);
  });

  it("starts from the first of two comments you made at once", async () => {
    const { inbox } = await open([
      workout(0x400, BEN, -40, {
        comments: [
          said(0x412, CAL, "second", -5),
          said(0x411, ANA, "between", -5),
          said(0x410, CAL, "first", -5),
        ],
      }),
    ]);
    const answer = (await inbox()).items.find((i) => i.kind === "answer");
    expect(answer?.kind === "answer" && answer.comments).toMatchObject([
      { text: "between" },
    ]);
  });

  it("is read once it was shown, and only what's newer is new again", async () => {
    const { store, inbox, count, apply } = await open([legs, bens, anas]);
    const { newestMs } = await inbox();
    await store.transaction((tx) => markInboxSeen(tx, writer, newestMs ?? 0));
    expect(await count()).toBe(0);
    expect((await inbox()).items).toHaveLength(5);
    await apply({
      workouts: [
        {
          ...bens,
          comments: [...bens.comments, said(0x214, ANA, "again", -0.5)],
        },
      ],
    });
    expect((await inbox()).items.filter((i) => i.unread)).toMatchObject([
      { key: `answer:${u(0x200)}` },
    ]);
  });

  it("clears one thing, and brings back only what's newer under it", async () => {
    const { inbox, clear, apply } = await open([legs, bens, anas]);
    for (const item of (await inbox()).items) await clear(item);
    expect(await inbox()).toEqual({
      items: [],
      unreadCount: 0,
      newestMs: null,
    });
    await apply({
      workouts: [
        { ...legs, comments: [...legs.comments, said(0x112, ANA, "wow", 0)] },
      ],
    });
    const { items } = await inbox();
    expect(brief(items)).toEqual([[`cheer:${u(0x100)}`, true]]);
    expect(items[0]?.kind === "cheer" && items[0].activity).toHaveLength(1);
  });

  it("keeps a PR cleared even when the phone that did it finished with a fast clock", async () => {
    const { inbox, apply } = await open([workout(0x100, CAL, 3, { pr: true })]);
    const key = `yourPr:${u(0x100)}`;
    expect(brief((await inbox()).items)).toEqual([
      [key, false],
      [`joined:${BEN}`, true],
    ]);
    await apply({
      inboxMarks: [
        {
          id: u(0x500),
          ownerId: CAL,
          updatedAt: at(0),
          key,
          seenAt: null,
          clearedAt: at(0),
        },
      ],
    });
    expect(brief((await inbox()).items)).toEqual([[`joined:${BEN}`, true]]);
  });

  it("clears the PRs and the month too when a phone clears the whole list", async () => {
    const all = {
      id: u(0x501),
      ownerId: CAL,
      updatedAt: at(0),
      key: "all",
      seenAt: null,
      clearedAt: at(-1),
    };
    const { inbox, apply } = await open([
      legs,
      bens,
      anas,
      workout(0x710, CAL, -25 * 24),
    ]);
    expect(brief((await inbox()).items)).toContainEqual([
      "month:2026-11",
      false,
    ]);
    await apply({ inboxMarks: [all] });
    expect((await inbox()).items).toEqual([]);
    await apply({
      workouts: [workout(0x700, BEN, -0.5, { pr: true })],
    });
    expect(brief((await inbox()).items)).toEqual([
      [`friendPr:${u(0x700)}`, false],
    ]);
  });

  it("finds a PR behind any number of workouts without one", async () => {
    const plain = (owner: Uuid, from: number) =>
      Array.from({ length: 70 }, (_, i) =>
        workout(from + i * 4, owner, -1 - i / 10),
      );
    const { inbox } = await open([
      ...plain(CAL, 0x1000),
      ...plain(BEN, 0x2000),
      workout(0x100, CAL, -200, { pr: true }),
      workout(0x200, BEN, -300, { pr: true }),
    ]);
    expect(brief((await inbox()).items)).toEqual([
      [`joined:${BEN}`, true],
      [`yourPr:${u(0x100)}`, false],
      [`friendPr:${u(0x200)}`, false],
    ]);
  });

  it("leaves out what's over 30 days old", async () => {
    const day = 24;
    const { inbox } = await open(
      [
        workout(0x100, CAL, -40 * day, {
          pr: true,
          comments: [said(0x110, BEN, "old", -39 * day)],
        }),
        workout(0x200, BEN, -40 * day, {
          pr: true,
          comments: [
            said(0x210, CAL, "yours", -39 * day),
            said(0x211, BEN, "old", -38 * day),
          ],
        }),
      ],
      -100 * day,
    );
    // Cal trained in November, so the recap from the first of December stays.
    expect(brief((await inbox()).items)).toEqual([
      [`joined:${BEN}`, true],
      ["month:2026-11", false],
    ]);
  });

  it("says nothing is new before the first sync is over", async () => {
    const { db, apply, inbox, count } = await open([], null);
    await db.run("UPDATE sync_meta SET activity_seen_ms = NULL WHERE id = 1");
    await apply({ workouts: [legs], hasMore: true });
    expect(await count()).toBe(0);
    // Reading it now must not mark the rest as new.
    expect(await inbox()).toMatchObject({ unreadCount: 0, newestMs: null });
    await apply({ workouts: [bens] });
    expect(await count()).toBe(0);
    expect((await inbox()).newestMs).not.toBeNull();
  });

  it("marks nothing as read halfway through a later pull", async () => {
    const { store, apply, inbox, count } = await open([]);
    const nowMark = async () => (await inbox()).newestMs;
    await apply({ workouts: [legs], hasMore: true });
    expect(await count()).toBeGreaterThan(0);
    expect(await nowMark()).toBeNull();
    // The answers on Ben's workout come a page later and are older.
    await apply({ workouts: [bens], hasMore: true });
    expect(await nowMark()).toBeNull();
    // A list read before the pull began still has a time, so the write refuses too.
    const markAll = () =>
      store.transaction((tx) => markInboxSeen(tx, writer, NOW_MS));
    const before = await count();
    await markAll();
    expect(await count()).toBe(before);
    await apply({});
    expect(await nowMark()).not.toBeNull();
    await markAll();
    expect(await count()).toBe(0);
  });

  it("finds unsent marks through their index", async () => {
    const { raw, db } = await open([]);
    const seen: string[] = [];
    const store = await SqliteSyncStore.open({
      ...db,
      all: ((sql: string, params?: never) => {
        seen.push(sql);
        return db.all(sql, params);
      }) as typeof db.all,
    });
    await store.transaction((tx) => tx.listInboxMarks({ unsent: true }));
    const plan = raw.prepare(`EXPLAIN QUERY PLAN ${seen.at(-1)}`).all();
    expect(plan).toMatchObject([
      { detail: expect.stringMatching(/^SEARCH .* inbox_marks_unsent/) },
    ]);
  });

  it("queues a mark the server lost on the last page only", async () => {
    const { store, apply, clear, inbox } = await open([legs]);
    await store.transaction((tx) => tx.setMetadata({ lastProtocolVersion: 7 }));
    await clear((await inbox()).items[0]);
    const queued = () => store.transaction((tx) => tx.listOutbox());
    await apply({ reset: true, hasMore: true, workouts: [legs] });
    expect(await queued()).toEqual([]);
    await apply({});
    expect(await queued()).toMatchObject([
      {
        entity: "inboxMark",
        fields: { key: `cheer:${u(0x100)}`, clearedAt: at(-2) },
      },
    ]);
    await apply({});
    expect(await queued()).toHaveLength(1);
  });

  it("reads through indexes only", async () => {
    const { raw, db } = await open([legs, bens, anas]);
    const statements = new Set<string>();
    const spy = {
      ...db,
      get: ((sql: string, params?: never) => {
        statements.add(sql);
        return db.get(sql, params);
      }) as typeof db.get,
      all: ((sql: string, params?: never) => {
        statements.add(sql);
        return db.all(sql, params);
      }) as typeof db.all,
    };
    await readInbox(spy, { ownerId: CAL, nowMs: NOW_MS });
    expect(statements.size).toBeGreaterThan(8);
    for (const sql of statements) {
      const plan = raw.prepare(`EXPLAIN QUERY PLAN ${sql}`).all() as {
        detail: string;
      }[];
      for (const { detail } of plan) {
        if (
          /^SCAN (owners|people|sync_meta|CONSTANT|mine|\(subquery-\d+\)|\w+ VIRTUAL|json_each)/.test(
            detail,
          )
        )
          continue;
        expect(detail, sql).not.toMatch(/^SCAN/);
      }
    }
  });

  it("matches readInbox unreadCount across boundaries, per-key marks, clears, and replies on old workouts", async () => {
    const oldWorkout = workout(0x800, BEN, -60 * 24, {
      comments: [
        said(0x810, CAL, "nice lift two months ago", -59 * 24),
        // Reply after seenMs on a >30-day-old workout still counts as unread.
        said(0x811, ANA, "still strong", -2),
      ],
    });
    const boundary = workout(0x820, CAL, -10, {
      // Exact boundary at -4h (equals seenMs -> read) and -3h (after seenMs -> unread).
      reactions: [clap(BEN, 0x820, -4)],
      comments: [said(0x821, ANA, "at boundary", -4)],
    });
    const mixed = workout(0x830, CAL, -12, {
      reactions: [clap(BEN, 0x830, -6), clap(ANA, 0x830, -1)],
    });
    const perKeySeen = workout(0x840, CAL, -15, {
      comments: [said(0x841, BEN, "seen via key mark", -2)],
    });

    const { store, db, apply, inbox, count } = await open(
      [oldWorkout, boundary, mixed, perKeySeen],
      -4,
    );
    // Per-key seen mark hides `perKeySeen` without advancing global seenMs.
    await apply({
      inboxMarks: [
        {
          id: u(0x850),
          ownerId: CAL,
          updatedAt: at(-1),
          key: `cheer:${u(0x840)}`,
          seenAt: at(-1),
          clearedAt: null,
        },
      ],
    });

    const full = await inbox();
    expect(full.unreadCount).toBe(2); // oldWorkout answer + mixed cheer (boundary at -4 is read, perKeySeen is seen)
    expect(await count()).toBe(full.unreadCount);

    // Clearing everything past -1h leaves 0 unread.
    await apply({
      inboxMarks: [
        {
          id: u(0x851),
          ownerId: CAL,
          updatedAt: at(0),
          key: "all",
          seenAt: null,
          clearedAt: at(-0.5),
        },
      ],
    });
    expect((await inbox()).unreadCount).toBe(0);
    expect(await count()).toBe(0);

    // Before first sync finishes (activity_seen_ms IS NULL), short-circuits to 0 in 1 query.
    await db.run("UPDATE sync_meta SET activity_seen_ms = NULL WHERE id = 1");
    const queries: string[] = [];
    const spy = {
      ...db,
      get: ((sql: string, params?: never) => {
        queries.push(sql);
        return db.get(sql, params);
      }) as typeof db.get,
      all: ((sql: string, params?: never) => {
        queries.push(sql);
        return db.all(sql, params);
      }) as typeof db.all,
    };
    expect(
      await readInboxUnreadCount(spy, { ownerId: CAL, nowMs: NOW_MS }),
    ).toBe(0);
    expect(queries).toHaveLength(1);
    store.stopCheckpoints();
  });
});
