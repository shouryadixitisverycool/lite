// Routine weekdays (protocol 4), and the default for who can see new workouts,
// lasting exercise notes (both protocol 5), split sets (protocol 6), how you do
// an exercise (protocol 7) and how far you've read (protocol 8), when the app and
// the server are different ages. Two parts start on a real older server, at
// protocol 3 and 5, and then deploy this checkout over it on the same database.

import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import {
  exerciseNoteId,
  exerciseSettingId,
  INBOX_ALL,
  inboxMarkId,
  libraryExerciseId,
  newWorkoutPrivacy,
  PROTOCOL_VERSION,
  type PullResponse,
  type PushResponse,
  SPLIT_SETS_PROTOCOL_VERSION,
  type Uuid,
  uuidv7,
  WEEKDAYS_PROTOCOL_VERSION,
  type Weekday,
} from "../../packages/core/src/index.ts";
import { api, Device, type Session, WireLog, waitFor } from "./client.ts";
import { type Stack, startStack } from "./harness.ts";

const PASSWORD = "correct horse battery staple";
const databaseUrl = process.env.LITE_TEST_DATABASE_URL;
const oldServerBin = process.env.LITE_E2E_OLD_SERVER_BIN;
const v5ServerBin = process.env.LITE_E2E_V5_SERVER_BIN;
const OLD = WEEKDAYS_PROTOCOL_VERSION - 1;
/** Every version without split sets. 5 is what app 1.2.0 speaks. */
const OLDER_APPS = Array.from(
  { length: SPLIT_SETS_PROTOCOL_VERSION - 1 },
  (_, i) => String(i + 1),
);

async function register(
  stack: Stack,
  wire: WireLog,
  username: string,
): Promise<Device> {
  const res = await api<Session>(stack.baseUrl, "POST", "/v1/register", {
    protocol: String(OLD),
    body: {
      inviteCode: await stack.adminInvite(),
      username,
      password: PASSWORD,
      device: { name: `${username} phone`, platform: "android" },
    },
  });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  const d = new Device(stack.baseUrl, wire, username, res.body);
  // A device pulls its history before it pushes anything.
  await d.sync();
  return d;
}

/** A second device with its own sign-in, because the server doesn't nudge the one that pushed. */
async function signIn(
  stack: Stack,
  wire: WireLog,
  username: string,
): Promise<Device> {
  const res = await api<Session>(stack.baseUrl, "POST", "/v1/login", {
    protocol: String(OLD),
    body: {
      username,
      password: PASSWORD,
      device: { name: `${username} tablet`, platform: "android" },
    },
  });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  return new Device(stack.baseUrl, wire, "tablet", res.body);
}

function addRoutine(
  d: Device,
  id: Uuid,
  weekdays: Weekday[],
): Promise<unknown> {
  return d.write((tx, w) =>
    w.createRoutine(tx, id, {
      name: "Push",
      position: 0,
      exercises: [],
      weekdays,
    }),
  );
}

const defaultOn = (d: Device) =>
  d.store.transaction(
    async (tx) => (await tx.getProfile(d.userId))?.privateByDefault ?? false,
  );

const SQUAT = libraryExerciseId("Barbell_Squat");

const noteOn = (d: Device) =>
  d.store.transaction(
    async (tx) =>
      (await tx.getExerciseNote(exerciseNoteId(d.userId, SQUAT)))?.text,
  );

const doneAsOn = (d: Device) =>
  d.store.transaction(
    async (tx) =>
      (await tx.getExerciseSetting(exerciseSettingId(d.userId, SQUAT)))?.doneAs,
  );

const seenOn = (d: Device) =>
  d.store.transaction(
    async (tx) =>
      (await tx.getInboxMark(inboxMarkId(d.userId, INBOX_ALL)))?.seenMs,
  );

const FIRST = "2026-12-15T09:05:00.000Z";
const SECOND = "2026-12-15T09:06:00.000Z";

/** Starts a workout with one set: right side first, left side after it. */
async function addSplitSet(d: Device): Promise<{ workoutId: Uuid; id: Uuid }> {
  const [workoutId, entryId, id] = [uuidv7(), uuidv7(), uuidv7()];
  await d.write(async (tx, w) => {
    await w.createWorkout(tx, workoutId, {
      title: "Curls",
      startedAt: "2026-12-15T09:00:00.000Z",
    });
    await w.createEntry(tx, entryId, {
      workoutId,
      exerciseId: uuidv7(),
      position: 0,
    });
    await w.createSet(tx, id, {
      workoutId,
      entryId,
      position: 0,
      weightG: 20_000,
      reps: 8,
      completedAt: FIRST,
      side: "right",
      otherWeightG: 17_500,
      otherReps: 10,
    });
    await w.patchSet(tx, id, { otherCompletedAt: SECOND, prKinds: ["reps"] });
  });
  return { workoutId, id };
}

const splitSetOn = (d: Device, id: Uuid) =>
  d.store.transaction(async (tx) => {
    const s = await tx.getSet(id);
    return (
      s && [
        s.weightG,
        s.reps,
        s.completedAt,
        s.side,
        s.otherWeightG,
        s.otherReps,
        s.otherCompletedAt,
        s.prKinds.join(),
      ]
    );
  });

const daysOn = (d: Device, id: Uuid) =>
  d.store.listRoutines().find((r) => r.id === id)?.weekdays;

describe("an older app on this server", {
  skip: databaseUrl ? false : "LITE_TEST_DATABASE_URL is not set",
}, () => {
  let stack: Stack;

  before(async () => {
    stack = await startStack(databaseUrl as string);
  });
  after(async () => {
    await stack?.stop();
  });

  test("editing a routine keeps its days", async () => {
    const phone = await register(stack, new WireLog(), "alice");
    const id = uuidv7();
    await addRoutine(phone, id, [1, 4]);
    await phone.sync();

    for (const [i, protocol] of ["1", "2", String(OLD)].entries()) {
      const name = `Push ${protocol}`;
      const res = await api<PushResponse>(
        stack.baseUrl,
        "POST",
        "/v1/sync/push",
        {
          token: phone.token as string,
          protocol,
          body: {
            ops: [
              {
                opId: uuidv7(),
                entity: "routine",
                id,
                kind: "upsert",
                fields: { name, position: i, exercises: [], folderId: null },
              },
            ],
          },
        },
      );
      assert.equal(res.status, 200, JSON.stringify(res.body));
      assert.equal(res.body.results[0]?.status, "applied");
      const pull = await api<PullResponse>(
        stack.baseUrl,
        "GET",
        "/v1/sync/pull",
        { token: phone.token as string, protocol },
      );
      assert.equal(pull.body.routines[0]?.name, name);

      await phone.sync();
      assert.equal(phone.store.listRoutines()[0]?.name, name);
      assert.deepEqual(daysOn(phone, id), [1, 4]);
    }
  });

  test("editing one side of a set keeps the other", async () => {
    const phone = await register(stack, new WireLog(), "cara");
    const { id } = await addSplitSet(phone);
    await phone.sync();

    for (const [i, protocol] of OLDER_APPS.entries()) {
      const weightG = 21_000 + i;
      const res = await api<PushResponse>(
        stack.baseUrl,
        "POST",
        "/v1/sync/push",
        {
          token: phone.token as string,
          protocol,
          body: {
            ops: [
              {
                opId: uuidv7(),
                entity: "set",
                id,
                kind: "upsert",
                fields: { weightG, prKinds: [] },
              },
            ],
          },
        },
      );
      assert.equal(res.status, 200, JSON.stringify(res.body));
      assert.equal(res.body.results[0]?.status, "applied");
      await phone.sync();
      assert.deepEqual(await splitSetOn(phone, id), [
        weightG,
        8,
        FIRST,
        "right",
        17_500,
        10,
        SECOND,
        "",
      ]);
    }
  });
});

describe("this app on an older server", {
  skip:
    databaseUrl && oldServerBin
      ? false
      : "LITE_TEST_DATABASE_URL or LITE_E2E_OLD_SERVER_BIN is not set",
}, () => {
  let stack: Stack;
  const devices: Device[] = [];

  before(async () => {
    stack = await startStack(databaseUrl as string, {
      serverBin: oldServerBin as string,
    });
  });
  after(async () => {
    for (const d of devices) {
      d.disconnectLive();
      d.engine.stop();
    }
    await stack?.stop();
  });

  test("it takes a push token from an app that names the alerts it knows", async () => {
    const phone = await register(stack, new WireLog(), "pusher");
    const send = (body: Record<string, unknown>) =>
      api<{ error?: string }>(stack.baseUrl, "PUT", "/v1/push/token", {
        protocol: String(OLD),
        token: phone.token as string,
        body,
      });
    // Push is off here, so this is as far as a body it can read gets.
    const named = await send({ token: "abc", kinds: ["comment", "answer"] });
    assert.deepEqual([named.status, named.body.error], [409, "push_off"]);
    const wrong = await send({ token: 1 });
    assert.deepEqual(
      [wrong.status, wrong.body.error],
      [400, "invalid_request"],
    );
  });

  test("what the server doesn't know waits, and follows once it's updated", async () => {
    const wire = new WireLog();
    const phone = await register(stack, wire, "bob");
    const tablet = await signIn(stack, wire, "bob");
    devices.push(phone, tablet);

    const id = uuidv7();
    const workoutId = uuidv7();
    await addRoutine(phone, id, [2, 6]);
    await phone.write((tx, w) =>
      w.createWorkout(tx, workoutId, {
        title: "Legs",
        startedAt: new Date().toISOString(),
        routineId: id,
      }),
    );
    // The default waits too, and hides new workouts all the same.
    const hiddenId = uuidv7();
    await phone.write(async (tx, w) => {
      await w.patchProfile(tx, { privateByDefault: true });
      await w.createWorkout(tx, hiddenId, {
        title: "Arms",
        startedAt: new Date().toISOString(),
        ...(await newWorkoutPrivacy(tx, phone.userId)),
      });
      // And a note on an exercise, and how you do it.
      await w.setExerciseNote(tx, SQUAT, "Rack at nine");
      await w.setExerciseSetting(tx, SQUAT, "leftRight");
    });
    // Reading your notifications queues nothing here, however often you do it.
    const seenMs = Date.parse(FIRST);
    for (const ms of [seenMs - 60_000, seenMs]) {
      await phone.write((tx, w) =>
        w.setInboxMark(tx, INBOX_ALL, { seenMs: ms }),
      );
    }
    const split = await addSplitSet(phone);
    const bothSides = await splitSetOn(phone, split.id);
    await phone.sync();
    assert.equal(phone.engine.getState().negotiatedVersion, OLD);
    assert.deepEqual(
      phone.store.getOutbox().map((op) => op.fields),
      [
        { weekdays: [2, 6] },
        { privateByDefault: true },
        { exerciseId: SQUAT, text: "Rack at nine" },
        { exerciseId: SQUAT, doneAs: "leftRight" },
        { side: "right", otherWeightG: 17_500, otherReps: 10 },
        { otherCompletedAt: SECOND, prKinds: ["reps"] },
      ],
    );
    assert.equal(await noteOn(phone), "Rack at nine");
    assert.equal(await doneAsOn(phone), "leftRight");
    assert.equal(await defaultOn(phone), true);
    assert.deepEqual(phone.store.getSyncErrors(), []);
    assert.deepEqual(daysOn(phone, id), [2, 6]);

    // The other device gets the routine and the workout, and no days.
    await tablet.sync();
    assert.deepEqual(daysOn(tablet, id), []);
    assert.deepEqual(
      new Map(tablet.store.listWorkouts().map((w) => [w.id, w.private])),
      new Map([
        [workoutId, false],
        [hiddenId, true],
        [split.workoutId, false],
      ]),
    );
    assert.equal(await defaultOn(tablet), false);
    assert.equal(await noteOn(tablet), undefined);
    assert.equal(await doneAsOn(tablet), undefined);
    // It gets the side logged first, as an ordinary set.
    assert.deepEqual(await splitSetOn(tablet, split.id), [
      20_000,
      8,
      FIRST,
      null,
      null,
      null,
      null,
      "",
    ]);

    // Later edits go out past the waiting op, and pulls leave the days alone.
    await phone.write((tx, w) => w.patchRoutine(tx, id, { name: "Pull" }));
    await phone.sync();
    await tablet.sync();
    assert.equal(tablet.store.listRoutines()[0]?.name, "Pull");
    assert.deepEqual(daysOn(phone, id), [2, 6]);

    // The live socket works on the old version, and its next hello brings the
    // news that the server was updated.
    phone.engine.start();
    tablet.engine.start();
    phone.connectLive();
    tablet.connectLive();
    await waitFor("both live sockets", () =>
      devices.every((d) => d.live?.getStatus() === "connected"),
    );
    await stack.upgrade();
    await waitFor(
      "the days on the tablet",
      () => daysOn(tablet, id)?.join() === "2,6",
      15_000,
    );
    // The other device can hear of a push before its answer reaches the phone.
    await waitFor(
      "an empty outbox",
      () => phone.store.getOutbox().length === 0,
    );
    await waitFor("the default on the tablet", () => defaultOn(tablet), 15_000);
    await waitFor(
      "the note on the tablet",
      async () => (await noteOn(tablet)) === "Rack at nine",
      15_000,
    );
    await waitFor(
      "how you do it on the tablet",
      async () => (await doneAsOn(tablet)) === "leftRight",
      15_000,
    );
    await waitFor(
      "how far you've read on the tablet",
      async () => (await seenOn(tablet)) === seenMs,
      15_000,
    );
    await waitFor(
      "both sides on the tablet",
      async () =>
        JSON.stringify(await splitSetOn(tablet, split.id)) ===
        JSON.stringify(bothSides),
      15_000,
    );
    assert.deepEqual(await splitSetOn(phone, split.id), bothSides);
    assert.equal(phone.engine.getState().negotiatedVersion, PROTOCOL_VERSION);
    assert.deepEqual(phone.terminal, []);
    assert.deepEqual(phone.store.getSyncErrors(), []);
    assert.deepEqual(daysOn(phone, id), [2, 6]);
  });
});

describe("this app on a protocol 5 server", {
  skip:
    databaseUrl && v5ServerBin
      ? false
      : "LITE_TEST_DATABASE_URL or LITE_E2E_V5_SERVER_BIN is not set",
}, () => {
  let stack: Stack;
  const devices: Device[] = [];

  before(async () => {
    stack = await startStack(databaseUrl as string, {
      serverBin: v5ServerBin as string,
    });
  });
  after(async () => {
    for (const d of devices) {
      d.disconnectLive();
      d.engine.stop();
    }
    await stack?.stop();
  });

  test("the other side waits, and follows once the server is updated", async () => {
    const wire = new WireLog();
    const phone = await register(stack, wire, "dana");
    const tablet = await signIn(stack, wire, "dana");
    devices.push(phone, tablet);

    const routineId = uuidv7();
    const rightSides = [
      {
        exerciseId: SQUAT,
        setNumber: 1,
        weightG: 20_000,
        reps: 8,
        rightWeightG: 17_500,
        rightReps: 10,
      },
    ];
    const rightSidesOn = (d: Device) =>
      d.store.listRoutines().find((r) => r.id === routineId)?.rightSides;
    await phone.write(async (tx, w) => {
      // Version 5 knows these two, so they go out at once.
      await w.patchProfile(tx, { privateByDefault: true });
      await w.setExerciseNote(tx, SQUAT, "Rack at nine");
      await w.createRoutine(tx, routineId, {
        name: "Curls",
        position: 0,
        exercises: [],
        weekdays: [1],
        rightSides,
      });
      // This one it doesn't.
      await w.setExerciseSetting(tx, SQUAT, "left");
    });
    const split = await addSplitSet(phone);
    const bothSides = await splitSetOn(phone, split.id);
    await phone.sync();
    assert.equal(phone.engine.getState().negotiatedVersion, 5);
    assert.deepEqual(phone.store.getSyncErrors(), []);
    assert.deepEqual(
      phone.store.getOutbox().map((op) => op.fields),
      [
        { rightSides },
        { exerciseId: SQUAT, doneAs: "left" },
        { side: "right", otherWeightG: 17_500, otherReps: 10 },
        { otherCompletedAt: SECOND, prKinds: ["reps"] },
      ],
    );
    assert.deepEqual(await splitSetOn(phone, split.id), bothSides);

    // The other device gets everything else, and the side logged first.
    await tablet.sync();
    assert.equal(await defaultOn(tablet), true);
    assert.equal(await noteOn(tablet), "Rack at nine");
    assert.deepEqual(daysOn(tablet, routineId), [1]);
    assert.deepEqual(rightSidesOn(tablet), []);
    assert.deepEqual(await splitSetOn(tablet, split.id), [
      20_000,
      8,
      FIRST,
      null,
      null,
      null,
      null,
      "",
    ]);

    phone.engine.start();
    tablet.engine.start();
    phone.connectLive();
    tablet.connectLive();
    await waitFor("both live sockets", () =>
      devices.every((d) => d.live?.getStatus() === "connected"),
    );
    await stack.upgrade();
    await waitFor(
      "both sides on the tablet",
      async () =>
        JSON.stringify(await splitSetOn(tablet, split.id)) ===
        JSON.stringify(bothSides),
      15_000,
    );
    await waitFor(
      "the routine's right sides on the tablet",
      () => JSON.stringify(rightSidesOn(tablet)) === JSON.stringify(rightSides),
      15_000,
    );
    await waitFor(
      "how you do it on the tablet",
      async () => (await doneAsOn(tablet)) === "left",
      15_000,
    );
    // The other device can hear of a push before its answer reaches the phone.
    await waitFor(
      "an empty outbox",
      () => phone.store.getOutbox().length === 0,
    );
    assert.deepEqual(await splitSetOn(phone, split.id), bothSides);
    assert.deepEqual(rightSidesOn(phone), rightSides);
    assert.equal(phone.engine.getState().negotiatedVersion, PROTOCOL_VERSION);
    assert.deepEqual(phone.terminal, []);
    assert.deepEqual(phone.store.getSyncErrors(), []);
  });
});
