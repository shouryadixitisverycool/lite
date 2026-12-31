// Who sees reactions, comments and private workouts, with real clients on a
// real server. Ben owns the workouts. Ana and Cal are Ben's friends and don't
// know each other. Dee is Ana's friend only.
//
// Steps run in order and share one server. Checks cover the stores and also
// everything each phone received, over HTTP and the live socket.

import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import {
  addComment,
  type CreateInviteResponse,
  deleteComment,
  exerciseNoteId,
  exerciseSettingId,
  INBOX_ALL,
  inboxMarkId,
  libraryExerciseId,
  newWorkoutPrivacy,
  setWorkoutPrivate,
  toggleReaction,
  type Uuid,
  uuidv7,
  workoutReactionId,
} from "../../packages/core/src/index.ts";
import { api, Device, type Session, WireLog, waitFor } from "./client.ts";
import { type Stack, startStack } from "./harness.ts";

const databaseUrl = process.env.LITE_TEST_DATABASE_URL;
const SQUAT = libraryExerciseId("Barbell_Squat");
const PASSWORD = "correct horse battery staple";
// Long enough for a wrong nudge to arrive: the server holds one owner's
// messages back for at most a second.
const QUIET_MS = 1_300;

function iso(offsetMs = 0): string {
  return new Date(Date.now() + offsetMs).toISOString();
}

describe("who sees reactions, comments and private workouts", {
  skip: databaseUrl ? false : "LITE_TEST_DATABASE_URL is not set",
}, () => {
  let stack: Stack;
  const wire = new WireLog();
  const devices: Device[] = [];

  let ben: Device;
  let ana: Device;
  let cal: Device;
  let dee: Device;

  let legs: Uuid;
  let legsSet: Uuid;
  let anaComment: Uuid;
  let calComment: Uuid;

  async function register(username: string, code?: string): Promise<Device> {
    const res = await api<Session>(stack.baseUrl, "POST", "/v1/register", {
      body: {
        inviteCode: code ?? (await stack.adminInvite()),
        username,
        password: PASSWORD,
        device: { name: `${username} phone`, platform: "android" },
      },
    });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    const d = new Device(stack.baseUrl, wire, username, res.body);
    devices.push(d);
    return d;
  }

  /** A phone that has never synced, for the same account. */
  function fresh(d: Device, name: string): Device {
    const f = new Device(stack.baseUrl, wire, name, d.session);
    devices.push(f);
    return f;
  }

  async function befriend(a: Device, b: Device): Promise<void> {
    const inv = await api<CreateInviteResponse>(
      stack.baseUrl,
      "POST",
      "/v1/invites",
      { token: a.token as string },
    );
    assert.equal(inv.status, 201, JSON.stringify(inv.body));
    const acc = await api(
      stack.baseUrl,
      "POST",
      `/v1/invites/${encodeURIComponent(inv.body.token)}/accept`,
      { token: b.token as string },
    );
    assert.equal(acc.status, 200, JSON.stringify(acc.body));
  }

  async function unfriend(a: Device, b: Device): Promise<void> {
    const res = await api(stack.baseUrl, "DELETE", `/v1/friends/${b.userId}`, {
      token: a.token as string,
    });
    assert.equal(res.status, 204);
  }

  async function logWorkout(
    d: Device,
    title: string,
    options: { private?: boolean; exerciseId?: Uuid } = {},
  ): Promise<{ workoutId: Uuid; setId: Uuid }> {
    const workoutId = uuidv7();
    const entryId = uuidv7();
    const setId = uuidv7();
    await d.write(async (tx, w) => {
      await w.createWorkout(tx, workoutId, {
        title,
        startedAt: iso(-3_600_000),
        finishedAt: iso(-60_000),
        ...(options.private ? { private: true } : {}),
      });
      await w.createEntry(tx, entryId, {
        workoutId,
        exerciseId: options.exerciseId ?? SQUAT,
        position: 0,
      });
      await w.createSet(tx, setId, {
        workoutId,
        entryId,
        position: 0,
        weightG: 100_000,
        reps: 5,
        completedAt: iso(-1_800_000),
        prKinds: ["weight"],
      });
    });
    return { workoutId, setId };
  }

  /** Queues an op the app would never write. `null` fields mean a delete. */
  async function sendRaw(
    d: Device,
    entity: "comment" | "reaction",
    rowId: Uuid,
    fields: Record<string, unknown> | null,
  ): Promise<void> {
    await d.write((tx) =>
      tx.appendOutbox({
        opId: uuidv7(),
        entity,
        rowId,
        kind: fields === null ? "delete" : "upsert",
        fields,
        createdAt: Date.now(),
      }),
    );
  }

  async function syncAll(...order: Device[]): Promise<void> {
    for (const d of order) await d.sync();
  }

  const commentTexts = (d: Device, workoutId: Uuid) =>
    d.store
      .listComments(workoutId)
      .sort((a, b) =>
        `${a.createdAt ?? "~"}${a.id}`.localeCompare(
          `${b.createdAt ?? "~"}${b.id}`,
        ),
      )
      .map((c) => c.text);

  /** Active reactions on a workout as `author:emoji`, `*` marking a set's. */
  const reactionKeys = (d: Device, workoutId: Uuid) =>
    d.store
      .listReactions()
      .filter((r) => r.workoutId === workoutId && !r.removed)
      .map((r) => {
        const name = devices.find((x) => x.userId === r.ownerId)?.name;
        return `${name}:${r.emoji}${r.setId === null ? "" : "*"}`;
      })
      .sort();

  /** Everything a phone was sent, as one string. */
  function received(name: string, mark = 0): string {
    const bodies = wire.since(mark, name).map((r) => JSON.stringify(r.body));
    const frames = devices
      .filter((d) => d.name === name)
      .flatMap((d) => d.frames.map((f) => f.data));
    return [...bodies, ...frames].join("\n");
  }

  function assertNeverReceived(name: string, secrets: string[], mark = 0) {
    const all = received(name, mark);
    for (const secret of secrets) {
      assert.ok(!all.includes(secret), `${name} was sent ${secret}`);
    }
  }

  function assertGone(d: Device, workoutId: Uuid): void {
    assert.equal(d.store.getWorkout(workoutId), null, `${d.name}: workout`);
    assert.deepEqual(d.store.listEntries(workoutId), [], `${d.name}: entries`);
    assert.deepEqual(d.store.listSets(workoutId), [], `${d.name}: sets`);
    assert.deepEqual(commentTexts(d, workoutId), [], `${d.name}: comments`);
    assert.deepEqual(
      d.store.listReactions().filter((r) => r.workoutId === workoutId),
      [],
      `${d.name}: reactions`,
    );
  }

  before(async () => {
    stack = await startStack(databaseUrl as string);
    ben = await register("ben");
    ana = await register("ana");
    cal = await register("cal");
    dee = await register("dee");
    await befriend(ben, ana);
    await befriend(ben, cal);
    await befriend(ana, dee);
    // A phone's first cycle only pulls, so get it out of the way.
    await syncAll(ben, ana, cal, dee);
  });

  after(async () => {
    for (const d of devices) {
      d.disconnectLive();
      d.engine.stop();
    }
    if (stack) await stack.stop();
  });

  test("friends of the owner see each other's reactions and comments", async () => {
    ({ workoutId: legs, setId: legsSet } = await logWorkout(ben, "Legs"));
    await syncAll(ben, ana, cal, dee);

    const target = { targetOwnerId: ben.userId, workoutId: legs };
    await ana.write(async (tx, w) => {
      await toggleReaction(tx, w, {
        ownerId: ana.userId,
        ...target,
        emoji: "🔥",
      });
      anaComment = (
        await addComment(tx, w, { workoutId: legs, text: "  ana says hi " })
      ).id;
    });
    await cal.write(async (tx, w) => {
      await toggleReaction(tx, w, {
        ownerId: cal.userId,
        ...target,
        setId: legsSet,
      });
      calComment = (
        await addComment(tx, w, { workoutId: legs, text: "cal says hi" })
      ).id;
    });
    await syncAll(ana, cal, ben, ana, dee);

    for (const d of [ben, ana, cal]) {
      assert.deepEqual(
        commentTexts(d, legs),
        ["ana says hi", "cal says hi"],
        d.name,
      );
      assert.deepEqual(reactionKeys(d, legs), ["ana:🔥", "cal:👏*"], d.name);
      assert.equal(d.store.getOutbox().length, 0);
      assert.deepEqual(d.store.getSyncErrors(), []);
    }
  });

  test("a friend's friend shows up as a name only", async () => {
    assert.equal(cal.store.getPeople()[ana.userId], "ana");
    assert.ok(
      cal.store.getMetadata().owners.every((o) => o.userId !== ana.userId),
    );
    assert.equal(cal.store.getProfile(ana.userId), null);

    // Ana trains and syncs. Nothing about it reaches Cal or the reverse.
    const own = await logWorkout(ana, "Ana's own workout");
    await ana.sync();
    await syncAll(cal, dee);
    assertNeverReceived("cal", [own.workoutId, "Ana's own workout"]);
    assert.ok(dee.store.getWorkout(own.workoutId), "dee is ana's friend");
  });

  test("a stranger receives nothing, and can't write", async () => {
    assertNeverReceived("dee", [
      legs,
      legsSet,
      anaComment,
      calComment,
      "ana says hi",
      ben.userId,
      cal.userId,
    ]);

    // Dee's app would never offer this, so write the ops by hand.
    const mark = wire.mark();
    await sendRaw(dee, "comment", uuidv7(), {
      workoutId: legs,
      text: "dee was here",
    });
    await sendRaw(dee, "reaction", workoutReactionId(dee.userId, legs), {
      workoutId: legs,
      emoji: "👏",
    });
    await sendRaw(dee, "comment", anaComment, null);
    await dee.sync();
    const push = wire.since(mark, "dee", "/v1/sync/push")[0]?.body as {
      results: { status: string; code?: string; message?: string }[];
    };
    assert.deepEqual(
      push.results.map((r) => [r.status, r.code]),
      [
        ["rejected", "forbidden"],
        ["rejected", "forbidden"],
        ["rejected", "forbidden"],
      ],
    );
    await syncAll(ben);
    assert.deepEqual(commentTexts(ben, legs), ["ana says hi", "cal says hi"]);
  });

  // This is the fifth and last sign-up the server allows one IP in 10 minutes.
  test("signing up with Ben's invite, made without adding a friend, shows neither the other", async () => {
    const invite = await api<{ code: string; addFriend: boolean }>(
      stack.baseUrl,
      "POST",
      "/v1/server-invites",
      { token: ben.token as string, body: { addFriend: false } },
    );
    assert.equal(invite.status, 201, JSON.stringify(invite.body));
    assert.equal(invite.body.addFriend, false);

    const eve = await register("eve", invite.body.code);
    await eve.sync();
    const own = await logWorkout(eve, "Eve's own workout");
    await syncAll(eve, ben);

    assert.deepEqual(
      eve.store.getMetadata().owners.map((o) => o.userId),
      [eve.userId],
    );
    assertNeverReceived("eve", [legs, legsSet, "ana says hi", ben.userId]);
    assertNeverReceived("ben", [own.workoutId, eve.userId]);
  });

  test("going private takes the workout off friends' phones over the live socket", async () => {
    for (const d of [ana, cal]) {
      d.connectLive();
      await waitFor(`${d.name} hello`, () =>
        d.nudges.find((n) => n.reason === "live_hello"),
      );
      await d.settle();
    }

    await ben.write((tx, w) => setWorkoutPrivate(tx, w, legs, true));
    await ben.sync();
    for (const d of [ana, cal]) {
      await waitFor(
        `${d.name} drops the workout`,
        () => d.store.getWorkout(legs) === null,
      );
      await d.settle();
      assertGone(d, legs);
    }
    assert.equal(cal.store.getPeople()[ana.userId], undefined, "name dropped");
    assert.deepEqual(commentTexts(ben, legs), ["ana says hi", "cal says hi"]);
    assert.equal(ben.store.getWorkout(legs)?.private, true);
  });

  test("hidden training sends friends nothing at all", async () => {
    // Let any late message from the last step arrive first.
    await new Promise((r) => setTimeout(r, QUIET_MS));
    await syncAll(ana, cal);
    const cursors = [ana, cal].map((d) => d.store.getMetadata().cursor);
    const nudges = [ana, cal].map((d) => d.nudges.length);
    const mark = wire.mark();

    const secretExercise = uuidv7();
    await ben.write((tx, w) =>
      w.createCustomExercise(tx, secretExercise, {
        name: "Secret Lift",
        kind: "weightReps",
        equipment: "barbell",
        primaryMuscles: ["shoulders"],
      }),
    );
    const hidden = await logWorkout(ben, "Hidden session", {
      private: true,
      exerciseId: secretExercise,
    });
    await ben.sync();
    await ben.write((tx, w) =>
      w.patchWorkout(tx, hidden.workoutId, { title: "Hidden, renamed" }),
    );
    await ben.write((tx, w) => w.patchWorkout(tx, legs, { notes: "sore" }));
    await ben.sync();
    // Never visible, so not even its deletion shows.
    await ben.write((tx, w) => w.deleteRow(tx, "workout", hidden.workoutId));
    await ben.sync();

    await new Promise((r) => setTimeout(r, QUIET_MS));
    assert.deepEqual(
      [ana, cal].map((d) => d.nudges.length),
      nudges,
      "no live message",
    );
    await syncAll(ana, cal);
    assert.deepEqual(
      [ana, cal].map((d) => d.store.getMetadata().cursor),
      cursors,
      "the counter friends see didn't move",
    );
    for (const name of ["ana", "cal"]) {
      assertNeverReceived(
        name,
        [hidden.workoutId, hidden.setId, "Hidden", legs, "sore"],
        mark,
      );
      assertNeverReceived(name, [secretExercise, "Secret Lift"]);
    }

    // A phone that syncs from scratch learns nothing either.
    const calNew = fresh(cal, "cal-new-phone");
    await calNew.sync();
    assert.deepEqual(calNew.store.listWorkouts(ben.userId), []);
    // Cal was a friend when "Legs" was hidden, so its bare ID may come as a
    // tombstone. Nothing else about it does.
    assertNeverReceived("cal-new-phone", [
      hidden.workoutId,
      secretExercise,
      "Legs",
      legsSet,
      "says hi",
      anaComment,
      ana.userId,
    ]);
  });

  test("a comment that arrives after the workout went private is handed back", async () => {
    const open = await logWorkout(ben, "Closing soon");
    await ben.sync();
    for (const d of [ana, cal]) {
      await waitFor(`${d.name} has it`, () =>
        d.store.getWorkout(open.workoutId),
      );
      d.disconnectLive();
      await d.settle();
    }
    await ana.write((tx, w) =>
      addComment(tx, w, { workoutId: open.workoutId, text: "too late" }),
    );
    await ben.write((tx, w) => setWorkoutPrivate(tx, w, open.workoutId, true));
    await syncAll(ben, ana);
    assertGone(ana, open.workoutId);
    assert.equal(ana.store.getOutbox().length, 0);
    assert.deepEqual(ana.store.getSyncErrors(), []);
    assert.deepEqual(
      ana.events
        .filter((e) => e.type === "commentNotPosted")
        .map((e) => [e.workoutId, e.text]),
      [[open.workoutId, "too late"]],
    );
    await ben.sync();
    assert.deepEqual(commentTexts(ben, open.workoutId), []);
  });

  test("marking a workout private offline never shows it, however long the outbox", async () => {
    const mark = wire.mark();
    const { workoutId } = await logWorkout(ben, "Changed my mind");
    await ben.write((tx, w) => setWorkoutPrivate(tx, w, workoutId, true));
    await syncAll(ben, ana, cal);
    for (const name of ["ana", "cal"]) {
      assertNeverReceived(name, [workoutId, "Changed my mind"], mark);
    }
    assert.equal(ben.store.getWorkout(workoutId)?.private, true);
  });

  test("the default hides new workouts from their first moment, on every phone, and stays Ben's", async () => {
    await syncAll(ana, cal);
    const cursors = [ana, cal].map((d) => d.store.getMetadata().cursor);
    const mark = wire.mark();

    // A running workout, started the way the app does it.
    const start = async (d: Device, title: string) => {
      const workoutId = uuidv7();
      const entryId = uuidv7();
      await d.write(async (tx, w) => {
        await w.createWorkout(tx, workoutId, {
          title,
          startedAt: iso(-60_000),
          ...(await newWorkoutPrivacy(tx, d.userId)),
        });
        await w.createEntry(tx, entryId, {
          workoutId,
          exerciseId: SQUAT,
          position: 0,
        });
        await w.createSet(tx, uuidv7(), {
          workoutId,
          entryId,
          position: 0,
          weightG: 100_000,
          reps: 5,
          completedAt: iso(),
        });
      });
      return workoutId;
    };

    await ben.write((tx, w) => w.patchProfile(tx, { privateByDefault: true }));
    const running = await start(ben, "Quiet one");
    await ben.sync();
    // A phone that has never synced doesn't know the default yet.
    const benNew = fresh(ben, "ben-new-phone");
    const early = await start(benNew, "Quiet two");
    assert.equal(benNew.store.getWorkout(early)?.private, false);
    await benNew.sync();
    await benNew.sync();
    assert.deepEqual(benNew.store.getOutbox(), []);
    assert.equal(benNew.store.getWorkout(early)?.private, true);

    await syncAll(ana, cal);
    assert.deepEqual(
      [ana, cal].map((d) => d.store.getMetadata().cursor),
      cursors,
      "the counter friends see didn't move",
    );
    const calToo = fresh(cal, "cal-third-phone");
    await calToo.sync();
    for (const name of ["ana", "cal", "cal-third-phone"]) {
      assertNeverReceived(
        name,
        [running, early, "Quiet", '"privateByDefault":true'],
        mark,
      );
    }

    // Back to how the next steps expect it.
    await ben.write((tx, w) => w.patchProfile(tx, { privateByDefault: false }));
    for (const id of [running, early]) {
      await ben.write((tx, w) => w.deleteRow(tx, "workout", id));
    }
    await ben.sync();
  });

  test("a lasting note on an exercise reaches Ben's phones and nobody else", async () => {
    await syncAll(ana, cal);
    const cursors = [ana, cal].map((d) => d.store.getMetadata().cursor);
    const mark = wire.mark();
    const noteId = exerciseNoteId(ben.userId, SQUAT);
    const noteOn = (d: Device) =>
      d.store.transaction(
        async (tx) => (await tx.getExerciseNote(noteId))?.text,
      );

    await ben.write((tx, w) => w.setExerciseNote(tx, SQUAT, "Rack at nine"));
    await ben.sync();
    assert.deepEqual(ben.store.getOutbox(), []);
    const benNew = fresh(ben, "ben-notes-phone");
    await benNew.sync();
    assert.equal(await noteOn(benNew), "Rack at nine");

    await syncAll(ana, cal);
    assert.deepEqual(
      [ana, cal].map((d) => d.store.getMetadata().cursor),
      cursors,
      "the counter friends see didn't move",
    );

    // A workout with that exercise, which friends do get, doesn't carry it.
    const { workoutId } = await logWorkout(ben, "Noted squats");
    await ben.sync();
    await syncAll(ana, cal);
    assert.equal(ana.store.getWorkout(workoutId)?.title, "Noted squats");
    const calToo = fresh(cal, "cal-notes-phone");
    await calToo.sync();
    assert.equal(calToo.store.getWorkout(workoutId)?.title, "Noted squats");
    for (const name of ["ana", "cal", "cal-notes-phone"]) {
      assertNeverReceived(name, [noteId, "Rack at nine"], mark);
    }

    await benNew.write((tx, w) => w.setExerciseNote(tx, SQUAT, null));
    await benNew.sync();
    await ben.sync();
    assert.equal(await noteOn(ben), null);
    await ben.write((tx, w) => w.deleteRow(tx, "workout", workoutId));
    await syncAll(ben, ana, cal);
  });

  test("how Ben does an exercise reaches his phones and nobody else", async () => {
    await syncAll(ana, cal);
    const cursors = [ana, cal].map((d) => d.store.getMetadata().cursor);
    const mark = wire.mark();
    const id = exerciseSettingId(ben.userId, SQUAT);
    const doneAsOn = (d: Device) =>
      d.store.transaction(
        async (tx) => (await tx.getExerciseSetting(id))?.doneAs,
      );

    await ben.write((tx, w) => w.setExerciseSetting(tx, SQUAT, "leftRight"));
    await ben.sync();
    assert.deepEqual(ben.store.getOutbox(), []);
    const benNew = fresh(ben, "ben-settings-phone");
    await benNew.sync();
    assert.equal(await doneAsOn(benNew), "leftRight");
    await benNew.write((tx, w) => w.setExerciseSetting(tx, SQUAT, "right"));
    await benNew.sync();
    await ben.sync();
    assert.equal(await doneAsOn(ben), "right");

    await syncAll(ana, cal);
    assert.deepEqual(
      [ana, cal].map((d) => d.store.getMetadata().cursor),
      cursors,
      "the counter friends see didn't move",
    );
    for (const name of ["ana", "cal"]) assertNeverReceived(name, [id], mark);
  });

  test("how far Ben has read reaches Ben's phones and nobody else", async () => {
    await syncAll(ana, cal);
    const cursors = [ana, cal].map((d) => d.store.getMetadata().cursor);
    const mark = wire.mark();
    const cheer = `cheer:${legs}`;
    const ids = [INBOX_ALL, cheer].map((key) => inboxMarkId(ben.userId, key));
    const marksOn = (d: Device) =>
      d.store.transaction((tx) =>
        Promise.all(
          ids.map(async (id) => {
            const row = await tx.getInboxMark(id);
            return [row?.seenMs ?? null, row?.clearedMs ?? null];
          }),
        ),
      );
    const readAt = Date.now() - 60_000;

    await ben.write(async (tx, w) => {
      await w.setInboxMark(tx, INBOX_ALL, { seenMs: readAt });
      await w.setInboxMark(tx, cheer, { clearedMs: readAt - 5_000 });
    });
    await ben.sync();
    assert.deepEqual(ben.store.getOutbox(), []);
    const benNew = fresh(ben, "ben-inbox-phone");
    await benNew.sync();
    const want = [
      [readAt, null],
      [null, readAt - 5_000],
    ];
    assert.deepEqual(await marksOn(benNew), want);
    assert.equal(benNew.store.getMetadata().activitySeenMs, readAt);

    // A phone that was offline since before can't make it new again, and a
    // clock that runs fast settles on the server's time.
    await benNew.write((tx, w) =>
      w.setInboxMark(tx, cheer, { clearedMs: Date.now() + 86_400_000 }),
    );
    await benNew.sync();
    await ben.sync();
    const cleared = (await marksOn(ben))[1]?.[1] ?? 0;
    assert.ok(cleared > readAt && cleared <= Date.now() + 1_000);
    await benNew.sync();
    assert.deepEqual(benNew.store.getOutbox(), []);

    await syncAll(ana, cal);
    assert.deepEqual(
      [ana, cal].map((d) => d.store.getMetadata().cursor),
      cursors,
      "the counter friends see didn't move",
    );
    for (const name of ["ana", "cal"]) assertNeverReceived(name, ids, mark);
  });

  test("showing it again brings everything back", async () => {
    await ben.write((tx, w) => setWorkoutPrivate(tx, w, legs, false));
    await syncAll(ben, ana, cal, dee);
    for (const d of [ana, cal]) {
      assert.equal(d.store.getWorkout(legs)?.notes, "sore");
      assert.deepEqual(commentTexts(d, legs), ["ana says hi", "cal says hi"]);
      assert.deepEqual(reactionKeys(d, legs), ["ana:🔥", "cal:👏*"]);
    }
    assertNeverReceived("dee", [legs]);
  });

  test("the author and the owner can delete a comment, others can't", async () => {
    const extra: Uuid[] = [];
    await cal.write(async (tx, w) => {
      for (const text of ["one", "two"]) {
        extra.push((await addComment(tx, w, { workoutId: legs, text })).id);
      }
    });
    await syncAll(cal, ben, ana);
    assert.equal(commentTexts(ana, legs).length, 4);

    await cal.write((tx, w) => deleteComment(tx, w, extra[0] as Uuid));
    await ben.write((tx, w) => deleteComment(tx, w, extra[1] as Uuid));
    await syncAll(cal, ben, ana);
    // Ana tries Cal's first comment. It must survive, on Ana's phone too, where
    // nothing else changed and the next pull brings nothing.
    await sendRaw(ana, "comment", calComment, null);
    await syncAll(cal, ben, ana, cal, ben);
    for (const d of [ben, ana, cal]) {
      assert.deepEqual(
        commentTexts(d, legs),
        ["ana says hi", "cal says hi"],
        d.name,
      );
    }
    const rows = await stack.db.query(
      "SELECT text FROM comments WHERE id = ANY($1)",
      [extra],
    );
    assert.deepEqual(
      rows.rows.map((r) => r.text),
      ["", ""],
      "deleted text is blanked",
    );
  });

  test("unfriending removes what each wrote, for everyone", async () => {
    await unfriend(ben, ana);
    await syncAll(ana, cal, ben);
    assertGone(ana, legs);
    assert.deepEqual(ana.store.listWorkouts(ben.userId), []);
    for (const d of [ben, cal]) {
      assert.deepEqual(commentTexts(d, legs), ["cal says hi"], d.name);
      assert.deepEqual(reactionKeys(d, legs), ["cal:👏*"], d.name);
      assert.equal(d.store.getPeople()[ana.userId], undefined);
    }

    const mark = wire.mark();
    await cal.write((tx, w) =>
      addComment(tx, w, { workoutId: legs, text: "ana can't read this" }),
    );
    await syncAll(cal, ben, ana, cal);
    assertNeverReceived("ana", [legs, "ana can't read this"], mark);

    // Friends again: Ana gets the workout back, not her old rows.
    await befriend(ben, ana);
    await syncAll(ana, ben, cal);
    for (const d of [ben, ana, cal]) {
      assert.deepEqual(
        commentTexts(d, legs),
        ["cal says hi", "ana can't read this"],
        d.name,
      );
      assert.deepEqual(reactionKeys(d, legs), ["cal:👏*"], d.name);
    }
  });

  test("a fresh phone ends up with the same rows as one that followed along", async () => {
    for (const d of [ben, ana, cal]) {
      await d.sync();
      const again = fresh(d, `${d.name}-again`);
      await again.sync();
      const dump = (x: Device) => ({
        workouts: x.store
          .listWorkouts()
          .map((w) => [w.id, w.private])
          .sort(),
        comments: x.store
          .listComments()
          .map((c) => [c.id, c.ownerId, c.text])
          .sort(),
        reactions: x.store
          .listReactions()
          .filter((r) => !r.removed)
          .map((r) => [r.id, r.emoji])
          .sort(),
        people: x.store.getPeople(),
      });
      assert.deepEqual(dump(d), dump(again), d.name);
    }
  });
});
