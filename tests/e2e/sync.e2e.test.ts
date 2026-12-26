// Cross-stack contract tests: the real @lite/core client against the real
// lite-server binary and Postgres 18. Steps run in order and share one
// server, so later steps build on the accounts, friendships and workouts
// that earlier steps created.

import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import {
  type AcceptInviteResponse,
  type CreateInviteResponse,
  createFetchSyncTransport,
  libraryExerciseId,
  MAX_PUSH_OPS,
  MemorySyncStore,
  type MetaResponse,
  PROTOCOL_VERSION,
  type PullResponse,
  type PushRequest,
  type PushResponse,
  reactionId,
  resolveEffectiveSides,
  SyncEngine,
  selectFriendActivity,
  type Uuid,
  uuidv7,
  WS_CLOSE_PROTOCOL_TOO_NEW,
  WS_CLOSE_PROTOCOL_TOO_OLD,
  WS_CLOSE_UNAUTHORIZED,
} from "../../packages/core/src/index.ts";
import { api, Device, type Session, WireLog, waitFor } from "./client.ts";
import { type Stack, startStack } from "./harness.ts";

const databaseUrl = process.env.LITE_TEST_DATABASE_URL;

const TS_MS = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const BENCH = libraryExerciseId("Barbell_Bench_Press_-_Medium_Grip");
const SQUAT = libraryExerciseId("Barbell_Squat");
const PASSWORD = "correct horse battery staple";

function iso(offsetMs = 0): string {
  return new Date(Date.now() + offsetMs).toISOString();
}

function percentile(values: number[], p: number): number {
  if (values.length === 0) return Number.NaN;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(
    sorted.length - 1,
    Math.ceil((p / 100) * sorted.length) - 1,
  );
  return sorted[Math.max(0, idx)] ?? Number.NaN;
}

/** Checks every timestamp field on a pull page uses RFC 3339 UTC with ms. */
function assertPullTimestamps(page: PullResponse): void {
  assert.match(page.serverTime, TS_MS, "serverTime");
  for (const o of page.owners) {
    if (o.friendsSince !== null)
      assert.match(o.friendsSince, TS_MS, "friendsSince");
  }
  for (const w of page.workouts) {
    assert.match(w.updatedAt, TS_MS, "workout.updatedAt");
    assert.match(w.startedAt, TS_MS, "workout.startedAt");
    if (w.finishedAt !== null)
      assert.match(w.finishedAt, TS_MS, "workout.finishedAt");
    for (const e of w.entries) {
      for (const s of e.sets) {
        if (s.completedAt !== null)
          assert.match(s.completedAt, TS_MS, "set.completedAt");
      }
    }
    for (const r of w.reactions)
      assert.match(r.updatedAt, TS_MS, "reaction.updatedAt");
    for (const c of w.comments)
      assert.match(c.createdAt, TS_MS, "comment.createdAt");
  }
  for (const c of page.customExercises)
    assert.match(c.updatedAt, TS_MS, "customExercise.updatedAt");
}

describe("lite-server x @lite/core contract", {
  skip: databaseUrl ? false : "LITE_TEST_DATABASE_URL is not set",
}, () => {
  let stack: Stack;
  const wire = new WireLog();
  const devices: Device[] = [];

  let alicePhone: Device;
  let aliceTablet: Device;
  let bobPhone: Device;
  let bobTablet: Device;

  // Rows created in one step and checked in later ones.
  let liveWorkoutId: Uuid;
  let prSetId: Uuid;
  let plannedSetId: Uuid;
  let aliceCustomExerciseId: Uuid;
  let bobWorkoutId: Uuid;
  let aliceReactionToBobId: Uuid;

  function device(
    name: string,
    session: Session,
    opts?: { pullLimit?: number },
  ): Device {
    const d = new Device(stack.baseUrl, wire, name, session, opts);
    devices.push(d);
    return d;
  }

  async function login(username: string, deviceName: string): Promise<Session> {
    const res = await api<Session>(stack.baseUrl, "POST", "/v1/login", {
      body: {
        username,
        password: PASSWORD,
        device: { name: deviceName, platform: "android" },
      },
    });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    return res.body;
  }

  before(async () => {
    stack = await startStack(databaseUrl as string);
  });

  after(async () => {
    for (const d of devices) {
      d.disconnectLive();
      d.engine.stop();
    }
    if (stack) await stack.stop();

    const pushes = wire.records.filter(
      (r) => r.path === "/v1/sync/push" && r.status === 200,
    );
    const pulls = wire.records.filter(
      (r) => r.path === "/v1/sync/pull" && r.status === 200,
    );
    const row = (label: string, xs: number[]) =>
      xs.length === 0
        ? `  ${label.padEnd(22)} n=  0`
        : `  ${label.padEnd(22)} n=${String(xs.length).padStart(3)}  p50=${percentile(xs, 50).toFixed(1).padStart(6)}ms  p95=${percentile(xs, 95).toFixed(1).padStart(6)}ms  max=${Math.max(
            ...xs,
          )
            .toFixed(1)
            .padStart(6)}ms`;
    const lines = [
      "",
      "Round-trip latency against the real lite-server (loopback, Postgres 18):",
      row(
        "POST /v1/sync/push",
        pushes.map((r) => r.ms),
      ),
      row(
        "GET /v1/sync/pull",
        pulls.map((r) => r.ms),
      ),
    ];
    if (wire.liveLatencyMs.length > 0) {
      lines.push(row("push -> friend synced", wire.liveLatencyMs));
    }
    // node:test captures stdout per test, so print through the diagnostic channel.
    console.log(lines.join("\n"));
  });

  test("bootstrap: meta, admin invite, register, login, me, devices", async () => {
    const meta = await api<MetaResponse>(stack.baseUrl, "GET", "/v1/meta", {
      protocol: null,
    });
    assert.equal(meta.status, 200);
    // The server ships before the app, so it can be ahead of core.
    assert.ok(meta.body.protocolVersion >= PROTOCOL_VERSION);
    assert.ok(meta.body.minProtocolVersion <= PROTOCOL_VERSION);

    const code = await stack.adminInvite();
    const alice = await api<Session>(stack.baseUrl, "POST", "/v1/register", {
      body: {
        inviteCode: code,
        username: "alice",
        password: PASSWORD,
        device: { name: "Alice Phone", platform: "ios" },
      },
    });
    assert.equal(alice.status, 201, JSON.stringify(alice.body));
    alicePhone = device("alice-phone", alice.body);

    // An admin code, so Bob and Alice aren't friends until the friend
    // invite scenario below. A user's server invite would befriend them.
    const bob = await api<Session>(stack.baseUrl, "POST", "/v1/register", {
      body: {
        inviteCode: await stack.adminInvite(),
        username: "bob",
        password: PASSWORD,
        device: { name: "Bob Phone", platform: "android" },
      },
    });
    assert.equal(bob.status, 201, JSON.stringify(bob.body));
    bobPhone = device("bob-phone", bob.body);

    aliceTablet = device("alice-tablet", await login("alice", "Alice Tablet"));
    assert.equal(aliceTablet.userId, alicePhone.userId);
    assert.notEqual(aliceTablet.deviceId, alicePhone.deviceId);

    const me = await api<{ id: Uuid; username: string; deviceId: Uuid }>(
      stack.baseUrl,
      "GET",
      "/v1/me",
      {
        token: aliceTablet.token as string,
      },
    );
    assert.equal(me.status, 200);
    assert.equal(me.body.id, alicePhone.userId);
    assert.equal(me.body.username, "alice");
    assert.equal(me.body.deviceId, aliceTablet.deviceId);

    const devs = await api<{
      devices: Array<{ id: Uuid; current: boolean; name: string }>;
    }>(stack.baseUrl, "GET", "/v1/devices", {
      token: alicePhone.token as string,
    });
    assert.equal(devs.status, 200);
    assert.equal(devs.body.devices.length, 2);
    const current = devs.body.devices.filter((d) => d.current);
    assert.deepEqual(
      current.map((d) => d.id),
      [alicePhone.deviceId],
    );

    // First sync on each device: empty history, one page, flags persisted.
    for (const d of [alicePhone, aliceTablet, bobPhone]) {
      const res = await d.sync();
      assert.equal(res.pulledPages, 1);
      const m = d.store.getMetadata();
      assert.equal(m.firstSyncDone, true);
      assert.equal(m.pendingPrRecompute, false);
      assert.equal(
        d.recomputeCount,
        1,
        `${d.name} recomputes PRs once after first sync`,
      );
      assert.ok(m.cursor);
      assert.deepEqual(
        m.owners.map((o) => [o.userId, o.self]),
        [[d.userId, true]],
      );
      const page = d.lastPull();
      assert.ok(page);
      assertPullTimestamps(page);
    }
  });

  test("protocol versioning over HTTP and WebSocket", async () => {
    const token = bobPhone.token as string;
    const meta = await api<MetaResponse>(stack.baseUrl, "GET", "/v1/meta", {
      protocol: null,
    });
    const serverVersion = meta.body.protocolVersion;
    const missing = await api<{ error: string; protocolVersion: number }>(
      stack.baseUrl,
      "GET",
      "/v1/sync/pull",
      {
        token,
        protocol: null,
      },
    );
    assert.equal(missing.status, 400);
    assert.equal(missing.body.error, "protocol_too_new");

    const tooNew = await api<{ error: string; protocolVersion: number }>(
      stack.baseUrl,
      "GET",
      "/v1/sync/pull",
      {
        token,
        protocol: String(serverVersion + 1),
      },
    );
    assert.equal(tooNew.status, 400);
    assert.equal(tooNew.body.error, "protocol_too_new");
    assert.equal(tooNew.body.protocolVersion, serverVersion);

    const tooOld = await api<{ error: string; minProtocolVersion: number }>(
      stack.baseUrl,
      "GET",
      "/v1/sync/pull",
      {
        token,
        protocol: "0",
      },
    );
    assert.equal(tooOld.status, 426);
    assert.equal(tooOld.body.error, "protocol_too_old");
    assert.equal(typeof tooOld.body.minProtocolVersion, "number");

    // core's transport parses the same bodies into ApiErrorBody.
    const transport = createFetchSyncTransport({
      baseUrl: stack.baseUrl,
      getToken: () => token,
    });
    const oldRes = await transport.pull({ cursor: null }, 0);
    assert.equal(oldRes.ok, false);
    assert.ok(!oldRes.ok && oldRes.kind === "http");
    assert.equal(oldRes.status, 426);
    assert.equal(oldRes.errorBody?.error, "protocol_too_old");
    assert.equal(
      oldRes.errorBody?.minProtocolVersion,
      tooOld.body.minProtocolVersion,
    );
    const newRes = await transport.push({ ops: [] }, serverVersion + 1);
    assert.ok(!newRes.ok && newRes.kind === "http");
    assert.equal(newRes.status, 400);
    assert.equal(newRes.errorBody?.error, "protocol_too_new");
    assert.equal(newRes.errorBody?.protocolVersion, serverVersion);

    // A newer app that still supports this server speaks its version.
    const nextEngine = new SyncEngine({
      store: new MemorySyncStore(),
      transport,
      protocolVersion: serverVersion + 1,
      minServerProtocolVersion: serverVersion,
      recomputePrs: async () => {},
    });
    assert.equal((await nextEngine.runCycle()).status, "ok");
    assert.equal(nextEngine.getState().negotiatedVersion, serverVersion);

    // One that doesn't blocks on /v1/meta before sending anything.
    const futureEngine = new SyncEngine({
      store: new MemorySyncStore(),
      transport,
      protocolVersion: serverVersion + 1,
      minServerProtocolVersion: serverVersion + 1,
      recomputePrs: async () => {},
    });
    const blocked = await futureEngine.runCycle();
    assert.equal(blocked.status, "blocked");
    assert.ok(
      blocked.status === "blocked" && blocked.block.kind === "protocol_too_new",
    );

    // The live socket completes the upgrade, then closes with 4426 / 4400.
    for (const [version, code] of [
      [0, WS_CLOSE_PROTOCOL_TOO_OLD],
      [serverVersion + 1, WS_CLOSE_PROTOCOL_TOO_NEW],
    ] as const) {
      // Registered through device() so teardown disconnects it if waitFor throws.
      const probe = device(`probe-${version}`, bobPhone.session);
      probe.connectLive(version);
      const t = await waitFor(`live close ${code}`, () => probe.terminal[0]);
      assert.equal(t.code, code);
      assert.equal(probe.live?.getStatus(), "stopped_terminal");
      probe.disconnectLive();
    }
  });

  test("friend invite, live hello, and a friend's in-progress workout", async () => {
    const inv = await api<CreateInviteResponse>(
      stack.baseUrl,
      "POST",
      "/v1/invites",
      {
        token: alicePhone.token as string,
      },
    );
    assert.equal(inv.status, 201, JSON.stringify(inv.body));
    assert.ok(inv.body.token.length > 0);
    assert.match(inv.body.expiresAt, TS_MS);
    assert.ok(inv.body.url.includes(inv.body.token));

    const acc = await api<AcceptInviteResponse>(
      stack.baseUrl,
      "POST",
      `/v1/invites/${encodeURIComponent(inv.body.token)}/accept`,
      { token: bobPhone.token as string },
    );
    assert.equal(acc.status, 200, JSON.stringify(acc.body));
    assert.equal(acc.body.friend.userId, alicePhone.userId);
    assert.equal(acc.body.friend.displayName.length > 0, true);

    // A retry by the same acceptor (lost response) is idempotent.
    const again = await api<AcceptInviteResponse>(
      stack.baseUrl,
      "POST",
      `/v1/invites/${encodeURIComponent(inv.body.token)}/accept`,
      { token: bobPhone.token as string },
    );
    assert.equal(again.status, 200);
    assert.equal(again.body.friend.userId, alicePhone.userId);

    // Anyone else finds it used up.
    const carol = await api<Session>(stack.baseUrl, "POST", "/v1/register", {
      body: {
        inviteCode: await stack.adminInvite(),
        username: "carol",
        password: PASSWORD,
        device: { name: "Carol Phone", platform: "other" },
      },
    });
    assert.equal(carol.status, 201);
    const used = await api<{ error: string; message: string }>(
      stack.baseUrl,
      "POST",
      `/v1/invites/${encodeURIComponent(inv.body.token)}/accept`,
      { token: carol.body.token },
    );
    assert.equal(used.status, 410);
    assert.equal(used.body.error, "invite_expired");
    assert.equal(typeof used.body.message, "string");

    // Bob opens the app: socket says hello, which triggers a pull that brings Alice in.
    bobPhone.connectLive();
    await waitFor("bob hello nudge", () =>
      bobPhone.nudges.find((n) => n.reason === "live_hello"),
    );
    await waitFor("bob sees alice as owner", () =>
      bobPhone.store
        .getMetadata()
        .owners.some((o) => o.userId === alicePhone.userId && !o.self),
    );
    await bobPhone.settle();
    const aliceOwner = bobPhone.store
      .getMetadata()
      .owners.find((o) => o.userId === alicePhone.userId);
    assert.ok(aliceOwner?.friendsSince);
    assert.match(aliceOwner.friendsSince, TS_MS);

    // Alice logs offline on her phone: two completed sets and one planned, plus a custom exercise.
    liveWorkoutId = uuidv7();
    const entryId = uuidv7();
    prSetId = uuidv7();
    const set2 = uuidv7();
    plannedSetId = uuidv7();
    aliceCustomExerciseId = uuidv7();
    await alicePhone.write(async (tx, w) => {
      await w.createCustomExercise(tx, aliceCustomExerciseId, {
        name: "Landmine Press",
        kind: "weightReps",
        equipment: "barbell",
        primaryMuscles: ["shoulders"],
      });
      await w.createWorkout(tx, liveWorkoutId, {
        title: "Push",
        startedAt: iso(-600_000),
        source: "app",
      });
      await w.createEntry(tx, entryId, {
        workoutId: liveWorkoutId,
        exerciseId: BENCH,
        position: 0,
        restSeconds: 120,
      });
      await w.createSet(tx, prSetId, {
        workoutId: liveWorkoutId,
        entryId,
        position: 0,
        type: "normal",
        weightG: 100_000,
        reps: 5,
        completedAt: iso(-300_000),
        prKinds: ["weight"],
      });
      await w.createSet(tx, set2, {
        workoutId: liveWorkoutId,
        entryId,
        position: 1,
        type: "normal",
        weightG: 100_000,
        reps: 4,
        completedAt: iso(-100_000),
        prKinds: [],
      });
      await w.createSet(tx, plannedSetId, {
        workoutId: liveWorkoutId,
        entryId,
        position: 2,
        type: "normal",
        weightG: 100_000,
        reps: 5,
      });
    });
    assert.equal(alicePhone.store.getOutbox().length, 6);

    const nudgesBefore = bobPhone.nudges.length;
    const pushStarted = performance.now();
    const res = await alicePhone.sync();
    assert.equal(res.pushedOps, 6);
    assert.equal(alicePhone.store.getOutbox().length, 0);

    const changed = await waitFor("bob changed nudge", () =>
      bobPhone.nudges
        .slice(nudgesBefore)
        .find((n) => n.reason === "live_changed"),
    );
    assert.ok(changed.owners.includes(alicePhone.userId));
    const seen = await waitFor("bob pulled alice's workout", () => {
      const w = bobPhone.store.getWorkout(liveWorkoutId);
      return w && bobPhone.store.listSets(liveWorkoutId).length === 2
        ? w
        : null;
    });
    wire.liveLatencyMs.push(performance.now() - pushStarted);

    // Check the wire too, not just the store: no pull Bob received carries the planned set.
    for (const r of wire.records.filter(
      (x) => x.device === "bob-phone" && x.path === "/v1/sync/pull",
    )) {
      assert.ok(
        !JSON.stringify(r.body).includes(plannedSetId),
        "planned set id on the wire",
      );
    }

    assert.equal(seen.ownerId, alicePhone.userId);
    assert.equal(seen.finishedAt, null);
    const bobSets = bobPhone.store.listSets(liveWorkoutId);
    assert.ok(
      bobSets.every((s) => s.completedAt !== null),
      "friends only see completed sets",
    );
    assert.ok(
      !bobSets.some((s) => s.id === plannedSetId),
      "planned set must not leak",
    );
    // No workout Bob can see uses Alice's custom exercise yet.
    assert.deepEqual(bobPhone.store.listCustomExercises(alicePhone.userId), []);

    const activity = selectFriendActivity(
      [
        {
          workout: seen,
          entries: bobPhone.store.listEntries(liveWorkoutId),
          sets: bobSets,
        },
      ],
      Date.now(),
      bobPhone.store.getMetadata().serverClockOffsetMs,
    );
    assert.equal(activity.kind, "training_now");
    assert.ok(
      activity.kind === "training_now" && activity.completedSetCount === 2,
    );
    assert.ok(
      activity.kind === "training_now" && activity.currentExerciseId === BENCH,
    );

    // Alice herself still has the planned set.
    await alicePhone.sync();
    assert.equal(alicePhone.store.listSets(liveWorkoutId).length, 3);
  });

  test("registering with an invite made without a friend keeps you apart", async () => {
    const signUp = async (username: string, inviteCode: string) => {
      const res = await api<Session>(stack.baseUrl, "POST", "/v1/register", {
        body: {
          inviteCode,
          username,
          password: PASSWORD,
          device: { name: `${username} phone`, platform: "android" },
        },
      });
      assert.equal(res.status, 201, JSON.stringify(res.body));
      return device(`${username}-phone`, res.body);
    };
    const fay = await signUp("fay", await stack.adminInvite());
    const invite = await api<{ code: string; addFriend: boolean }>(
      stack.baseUrl,
      "POST",
      "/v1/server-invites",
      { token: fay.token as string, body: { addFriend: false } },
    );
    assert.equal(invite.status, 201);
    assert.equal(invite.body.addFriend, false);
    const gus = await signUp("gus", invite.body.code);
    for (const d of [fay, gus]) {
      await d.sync();
      assert.deepEqual(
        d.store.getMetadata().owners.map((o) => o.userId),
        [d.userId],
      );
    }
  });

  test("registering with a friend's server invite makes you friends", async () => {
    // New users, so the scenarios after this one keep their owner lists.
    const dana = await api<Session>(stack.baseUrl, "POST", "/v1/register", {
      body: {
        inviteCode: await stack.adminInvite(),
        username: "dana",
        password: PASSWORD,
        device: { name: "Dana Phone", platform: "android" },
      },
    });
    assert.equal(dana.status, 201, JSON.stringify(dana.body));
    const danaPhone = device("dana-phone", dana.body);
    await danaPhone.sync();
    assert.deepEqual(
      danaPhone.store.getMetadata().owners.map((o) => o.self),
      [true],
    );

    // Dana has the app open while Eli signs up.
    danaPhone.connectLive();
    await waitFor("dana hello nudge", () =>
      danaPhone.nudges.find((n) => n.reason === "live_hello"),
    );
    await danaPhone.settle();

    const invite = await api<{ code: string; expiresAt: string }>(
      stack.baseUrl,
      "POST",
      "/v1/server-invites",
      { token: danaPhone.token as string },
    );
    assert.equal(invite.status, 201);
    const nudgesBefore = danaPhone.nudges.length;
    const eli = await api<Session>(stack.baseUrl, "POST", "/v1/register", {
      body: {
        inviteCode: invite.body.code,
        username: "eli",
        password: PASSWORD,
        device: { name: "Eli Phone", platform: "ios" },
      },
    });
    assert.equal(eli.status, 201, JSON.stringify(eli.body));
    const eliPhone = device("eli-phone", eli.body);

    // The server nudges Dana, and Dana's next pull brings Eli in.
    const changed = await waitFor("dana changed nudge", () =>
      danaPhone.nudges
        .slice(nudgesBefore)
        .find((n) => n.reason === "live_changed"),
    );
    assert.ok(changed.owners.includes(eliPhone.userId));
    await waitFor("dana sees eli as owner", () =>
      danaPhone.store
        .getMetadata()
        .owners.some((o) => o.userId === eliPhone.userId && !o.self),
    );

    // Eli's first sync already has Dana.
    await eliPhone.sync();
    const danaOwner = eliPhone.store
      .getMetadata()
      .owners.find((o) => o.userId === danaPhone.userId);
    assert.ok(danaOwner?.friendsSince);
    assert.match(danaOwner.friendsSince, TS_MS);

    // A friend invite between them now says they're already friends.
    const inv = await api<CreateInviteResponse>(
      stack.baseUrl,
      "POST",
      "/v1/invites",
      { token: danaPhone.token as string },
    );
    assert.equal(inv.status, 201);
    const acc = await api<{ error: string }>(
      stack.baseUrl,
      "POST",
      `/v1/invites/${encodeURIComponent(inv.body.token)}/accept`,
      { token: eliPhone.token as string },
    );
    assert.equal(acc.status, 409);
    assert.equal(acc.body.error, "already_friends");
    danaPhone.disconnectLive();
  });

  test("PR reactions use a deterministic UUIDv5 and never duplicate", async () => {
    bobTablet = device("bob-tablet", await login("bob", "Bob Tablet"));
    await bobTablet.sync();
    assert.ok(
      bobTablet.store.getWorkout(liveWorkoutId),
      "bob tablet sees alice's workout",
    );

    const rid = reactionId(bobPhone.userId, prSetId);
    for (const d of [bobPhone, bobTablet]) {
      await d.write((tx, w) =>
        w.createReaction(
          tx,
          rid,
          { workoutId: liveWorkoutId, setId: prSetId },
          alicePhone.userId,
        ),
      );
    }
    const mark = wire.mark();
    await bobPhone.sync();
    await bobTablet.sync();
    // Both devices derived the same id, so the tablet's create lands on the
    // phone's row as a patch instead of making a second reaction.
    const phonePush = wire.since(mark, "bob-phone", "/v1/sync/push")[0];
    const tabletPush = wire.since(mark, "bob-tablet", "/v1/sync/push")[0];
    assert.ok(phonePush && tabletPush);
    for (const p of [phonePush, tabletPush]) {
      assert.deepEqual(
        (p.body as PushResponse).results.map((r) => r.status),
        ["applied"],
      );
      assert.equal((p.requestBody as PushRequest).ops[0]?.id, rid);
    }

    // Replay the phone's exact request, as if its response had been lost.
    const replay = await createFetchSyncTransport({
      baseUrl: stack.baseUrl,
      getToken: () => bobPhone.token,
    }).push(phonePush.requestBody as PushRequest, PROTOCOL_VERSION);
    assert.ok(replay.ok);
    assert.deepEqual(
      replay.data.results.map((r) => r.status),
      ["duplicate"],
    );

    const count = await stack.db.query(
      "SELECT count(*)::int AS n FROM reactions WHERE set_id = $1",
      [prSetId],
    );
    assert.equal(count.rows[0].n, 1);

    await alicePhone.sync();
    const reactions = alicePhone.store.listReactions(bobPhone.userId);
    assert.equal(reactions.length, 1);
    assert.equal(reactions[0]?.id, rid);
    assert.equal(reactions[0]?.targetOwnerId, alicePhone.userId);
    assert.equal(reactions[0]?.removed, false);

    // Reacting to a planned set is an expected race: rejected and removed locally, no sync error.
    const badId = reactionId(bobPhone.userId, plannedSetId);
    await bobPhone.write((tx, w) =>
      w.createReaction(
        tx,
        badId,
        { workoutId: liveWorkoutId, setId: plannedSetId },
        alicePhone.userId,
      ),
    );
    const badMark = wire.mark();
    await bobPhone.sync();
    const badPush = wire.since(badMark, "bob-phone", "/v1/sync/push")[0]
      ?.body as PushResponse | undefined;
    const badResult = badPush?.results[0];
    assert.equal(badResult?.status, "rejected");
    assert.ok(
      badResult?.status === "rejected" &&
        ["forbidden", "invalid"].includes(badResult.code),
      `expected forbidden or invalid, got ${JSON.stringify(badResult)}`,
    );
    assert.equal(
      bobPhone.store.listReactions().some((r) => r.id === badId),
      false,
    );
    assert.equal(bobPhone.store.getSyncErrors().length, 0);

    // Bob logs a finished workout; Alice reacts to it so Bob holds an Alice-owned reaction.
    bobWorkoutId = uuidv7();
    const bobEntry = uuidv7();
    const bobSet = uuidv7();
    await bobPhone.write(async (tx, w) => {
      await w.createWorkout(tx, bobWorkoutId, {
        title: "Legs",
        startedAt: iso(-7_200_000),
        finishedAt: iso(-3_600_000),
      });
      await w.createEntry(tx, bobEntry, {
        workoutId: bobWorkoutId,
        exerciseId: SQUAT,
        position: 0,
      });
      await w.createSet(tx, bobSet, {
        workoutId: bobWorkoutId,
        entryId: bobEntry,
        position: 0,
        weightG: 140_000,
        reps: 3,
        completedAt: iso(-5_000_000),
        prKinds: ["weight"],
      });
    });
    await bobPhone.sync();
    await alicePhone.sync();
    aliceReactionToBobId = reactionId(alicePhone.userId, bobSet);
    await alicePhone.write((tx, w) =>
      w.createReaction(
        tx,
        aliceReactionToBobId,
        { workoutId: bobWorkoutId, setId: bobSet },
        bobPhone.userId,
      ),
    );
    await alicePhone.sync();
    await bobPhone.settle();
    const fromAlice = bobPhone.store.listReactions(alicePhone.userId);
    assert.deepEqual(
      fromAlice.map((r) => r.id),
      [aliceReactionToBobId],
    );
  });

  test("multi-device edits converge with last-write-wins per field", async () => {
    await aliceTablet.sync();
    assert.equal(aliceTablet.store.listSets(liveWorkoutId).length, 3);

    // Both devices offline. Different fields on the workout, same field on a set.
    await alicePhone.write((tx, w) =>
      w.patchWorkout(tx, liveWorkoutId, { title: "Push A" }),
    );
    await aliceTablet.write((tx, w) =>
      w.patchWorkout(tx, liveWorkoutId, { notes: "felt strong" }),
    );
    await alicePhone.write((tx, w) =>
      w.patchSet(tx, plannedSetId, { reps: 6 }),
    );
    await aliceTablet.write((tx, w) =>
      w.patchSet(tx, plannedSetId, { reps: 7 }),
    );

    await alicePhone.sync();
    await aliceTablet.sync();
    await alicePhone.sync();

    for (const d of [alicePhone, aliceTablet]) {
      const w = d.store.getWorkout(liveWorkoutId);
      assert.equal(w?.title, "Push A", `${d.name} title`);
      assert.equal(w?.notes, "felt strong", `${d.name} notes`);
      const s = d.store
        .listSets(liveWorkoutId)
        .find((x) => x.id === plannedSetId);
      assert.equal(s?.reps, 7, `${d.name} reps: the later push wins`);
      assert.equal(d.store.getOutbox().length, 0);
    }
    const row = await stack.db.query(
      "SELECT title, notes FROM workouts WHERE id = $1",
      [liveWorkoutId],
    );
    assert.deepEqual(row.rows[0], { title: "Push A", notes: "felt strong" });
    const setRow = await stack.db.query("SELECT reps FROM sets WHERE id = $1", [
      plannedSetId,
    ]);
    assert.equal(setRow.rows[0].reps, 7);
  });

  test("a sides override reaches a second device and a friend, and clears to null", async () => {
    const workoutId = uuidv7();
    const entryId = uuidv7();
    const customId = aliceCustomExerciseId;
    await alicePhone.write(async (tx, w) => {
      await w.patchCustomExercise(tx, customId, { sides: 2 });
      await w.createWorkout(tx, workoutId, {
        title: "Rows",
        startedAt: "2026-12-14T17:00:00.000Z",
        finishedAt: "2026-12-14T18:00:00.000Z",
      });
      await w.createEntry(tx, entryId, {
        workoutId,
        exerciseId: customId,
        position: 0,
      });
      await w.createSet(tx, uuidv7(), {
        workoutId,
        entryId,
        position: 0,
        weightG: 30_000,
        reps: 10,
        completedAt: "2026-12-14T17:10:00.000Z",
      });
    });

    const expectSides = async (
      entrySides: 1 | null,
      customSides: 1 | 2,
      effective: 1 | 2,
    ) => {
      await alicePhone.sync();
      await aliceTablet.sync();
      await bobPhone.settle();
      assert.deepEqual(alicePhone.store.getSyncErrors(), []);
      for (const d of [alicePhone, aliceTablet, bobPhone]) {
        const entry = d.store
          .listEntries(workoutId)
          .find((e) => e.id === entryId);
        assert.ok(entry, `${d.name} has the entry`);
        assert.equal(entry.sides, entrySides, `${d.name} entry sides`);
        const customs = d.store.listCustomExercises(alicePhone.userId);
        assert.equal(
          customs.find((c) => c.id === customId)?.sides,
          customSides,
          `${d.name} custom sides`,
        );
        assert.equal(resolveEffectiveSides(entry, customs), effective, d.name);
      }
    };

    await expectSides(null, 2, 2);
    await alicePhone.write((tx, w) => w.patchEntry(tx, entryId, { sides: 1 }));
    await expectSides(1, 2, 1);
    await alicePhone.write((tx, w) =>
      w.patchEntry(tx, entryId, { sides: null }),
    );
    await expectSides(null, 2, 2);
    await alicePhone.write((tx, w) =>
      w.patchCustomExercise(tx, customId, { sides: 1 }),
    );
    await expectSides(null, 1, 1);

    // Later scenarios count Alice's workouts on Bob's phone.
    await alicePhone.write((tx, w) => w.deleteRow(tx, "workout", workoutId));
    await alicePhone.sync();
    await bobPhone.settle();
  });

  test("a delete on one device beats an offline set on another", async () => {
    const doomed = uuidv7();
    const entry = uuidv7();
    await alicePhone.write(async (tx, w) => {
      await w.createWorkout(tx, doomed, {
        title: "Doomed",
        startedAt: iso(-60_000),
      });
      await w.createEntry(tx, entry, {
        workoutId: doomed,
        exerciseId: SQUAT,
        position: 0,
      });
    });
    await alicePhone.sync();
    await aliceTablet.sync();
    assert.ok(aliceTablet.store.getWorkout(doomed));

    await aliceTablet.write((tx, w) => w.deleteRow(tx, "workout", doomed));
    const straySet = uuidv7();
    await alicePhone.write((tx, w) =>
      w.createSet(tx, straySet, {
        workoutId: doomed,
        entryId: entry,
        position: 0,
        weightG: 60_000,
        reps: 10,
        completedAt: iso(),
      }),
    );

    await aliceTablet.sync();
    const mark = wire.mark();
    const eventsBefore = alicePhone.events.length;
    await alicePhone.sync();

    const push = wire.since(mark, "alice-phone", "/v1/sync/push")[0]?.body as
      | PushResponse
      | undefined;
    assert.ok(push);
    const result = push.results[0];
    assert.equal(result?.status, "rejected");
    assert.ok(result?.status === "rejected");
    assert.equal(result.code, "deleted");
    assert.equal(result.deletedEntity, "workout");
    assert.equal(result.deletedId, doomed);

    assert.equal(alicePhone.engine.getState().status, "idle");
    assert.equal(alicePhone.store.getOutbox().length, 0, "outbox drains");
    assert.equal(
      alicePhone.store.getWorkout(doomed),
      null,
      "workout removed locally",
    );
    assert.equal(
      alicePhone.store.listSets(doomed).length,
      0,
      "stray set removed locally",
    );
    // The spec treats `deleted` as authoritative, not as a sync error.
    assert.equal(alicePhone.store.getSyncErrors().length, 0);
    const notice = alicePhone.events
      .slice(eventsBefore)
      .find((e) => e.type === "workoutDeletedElsewhere");
    assert.ok(
      notice,
      `expected a workoutDeletedElsewhere notice, got ${JSON.stringify(alicePhone.events.slice(eventsBefore))}`,
    );

    const setRow = await stack.db.query(
      "SELECT count(*)::int AS n FROM sets WHERE id = $1",
      [straySet],
    );
    assert.equal(setRow.rows[0].n, 0);
  });

  test("250+ queued ops push in 200-op batches and converge", async () => {
    const workoutIds: Uuid[] = [];
    await alicePhone.write(async (tx, w) => {
      for (let i = 0; i < 26; i += 1) {
        const wid = uuidv7();
        const eid = uuidv7();
        workoutIds.push(wid);
        await w.createWorkout(tx, wid, {
          title: `History ${i}`,
          startedAt: iso(-86_400_000 * (30 - i)),
          finishedAt: iso(-86_400_000 * (30 - i) + 3_600_000),
        });
        await w.createEntry(tx, eid, {
          workoutId: wid,
          exerciseId: BENCH,
          position: 0,
        });
        for (let s = 0; s < 8; s += 1) {
          await w.createSet(tx, uuidv7(), {
            workoutId: wid,
            entryId: eid,
            position: s,
            weightG: 60_000 + s * 2_500,
            reps: 8,
            completedAt: iso(-86_400_000 * (30 - i) + s * 60_000),
            prKinds: [],
          });
        }
      }
    });
    const queued = alicePhone.store.getOutbox().length;
    assert.equal(queued, 260);

    // Bob's live socket is open, so his pull can start as soon as the first
    // batch lands. Mark before the push so that pull is never missed.
    const mark = wire.mark();
    const res = await alicePhone.sync();
    assert.equal(res.pushedOps, 260);
    const batches = wire
      .since(mark, "alice-phone", "/v1/sync/push")
      .map((r) => r.pushOps);
    assert.deepEqual(batches, [MAX_PUSH_OPS, 260 - MAX_PUSH_OPS]);
    for (const r of wire.since(mark, "alice-phone", "/v1/sync/push")) {
      const body = r.body as PushResponse;
      assert.ok(body.results.every((x) => x.status === "applied"));
    }
    assert.equal(alicePhone.store.getOutbox().length, 0);

    const n = await stack.db.query(
      "SELECT count(*)::int AS n FROM sets WHERE workout_id = ANY($1::uuid[])",
      [workoutIds],
    );
    assert.equal(n.rows[0].n, 26 * 8);

    // Bob's pull of the same history is over 1 KiB and must arrive gzipped.
    await bobPhone.settle();
    const gz = wire
      .since(mark, "bob-phone", "/v1/sync/pull")
      .filter((r) => r.contentEncoding === "gzip");
    assert.ok(gz.length > 0, "expected a gzipped pull response");
    for (const wid of workoutIds) {
      assert.equal(bobPhone.store.listSets(wid).length, 8);
    }
  });

  test("multi-page first sync over gzip persists firstSyncDone and recomputes PRs once", async () => {
    const laptop = device(
      "alice-laptop",
      await login("alice", "Alice Laptop"),
      { pullLimit: 40 },
    );
    const mark = wire.mark();
    // The engine swallows listener exceptions, so record and assert afterwards.
    const midSync: Array<{
      firstSyncDone: boolean;
      pendingPrRecompute: boolean;
    }> = [];
    laptop.engine.subscribe((e) => {
      if (e.type === "pull_progress" && e.progress.hasMore) {
        const m = laptop.store.getMetadata();
        midSync.push({
          firstSyncDone: m.firstSyncDone,
          pendingPrRecompute: m.pendingPrRecompute,
        });
      }
    });
    const res = await laptop.sync();
    const pulls = wire.since(mark, "alice-laptop", "/v1/sync/pull");
    assert.ok(
      res.pulledPages >= 2,
      `expected several pages, got ${res.pulledPages}`,
    );
    assert.equal(pulls.length, res.pulledPages);
    for (const p of pulls) {
      assert.equal(p.status, 200);
      assertPullTimestamps(p.body as PullResponse);
    }
    // The server gzips responses of 1 KiB or more; a full first page always is.
    assert.equal(pulls[0]?.contentEncoding, "gzip");
    const pages = pulls.map((p) => p.body as PullResponse);
    assert.deepEqual(
      pages.map((p) => p.hasMore),
      [...Array(pages.length - 1).fill(true), false],
    );

    assert.equal(midSync.length, res.pulledPages - 1);
    for (const m of midSync) {
      assert.deepEqual(
        m,
        { firstSyncDone: false, pendingPrRecompute: true },
        "flags mid-sync",
      );
    }

    const m = laptop.store.getMetadata();
    assert.equal(m.firstSyncDone, true);
    assert.equal(m.pendingPrRecompute, false);
    assert.equal(
      laptop.recomputeCount,
      1,
      "PR recompute runs once, after the last page",
    );

    const serverIds = (
      await stack.db.query(
        "SELECT id::text FROM workouts WHERE owner_id = $1 AND NOT deleted ORDER BY id",
        [alicePhone.userId],
      )
    ).rows.map((r: { id: string }) => r.id);
    const laptopIds = laptop.store
      .listWorkouts(alicePhone.userId)
      .map((w) => w.id)
      .sort();
    // 26 history workouts from the batch step plus the live workout.
    assert.ok(serverIds.length >= 27);
    assert.deepEqual(laptopIds, serverIds);
    assert.deepEqual(
      laptop.store.listWorkouts(bobPhone.userId).map((w) => w.id),
      [bobWorkoutId],
    );

    // A second cycle is incremental: one small page, no new recompute.
    const again = await laptop.sync();
    assert.equal(again.pulledPages, 1);
    assert.equal(laptop.recomputeCount, 1);
  });

  test("unfriending wipes the ex-friend's rows from the other side", async () => {
    assert.ok(bobPhone.store.listWorkouts(alicePhone.userId).length > 0);
    assert.equal(
      bobPhone.store.listCustomExercises(alicePhone.userId).length,
      1,
    );
    assert.equal(bobPhone.store.listReactions(alicePhone.userId).length, 1);

    const nudgesBefore = bobPhone.nudges.length;
    const res = await api(
      stack.baseUrl,
      "DELETE",
      `/v1/friends/${bobPhone.userId}`,
      {
        token: alicePhone.token as string,
      },
    );
    assert.equal(res.status, 204);

    await waitFor("bob nudged after unfriend", () =>
      bobPhone.nudges
        .slice(nudgesBefore)
        .find((n) => n.reason === "live_changed"),
    );
    await waitFor("alice gone from bob's owners", () =>
      bobPhone.store
        .getMetadata()
        .owners.every((o) => o.userId !== alicePhone.userId),
    );
    await bobPhone.settle();

    assert.deepEqual(
      bobPhone.store.getMetadata().owners.map((o) => o.userId),
      [bobPhone.userId],
    );
    assert.equal(bobPhone.store.listWorkouts(alicePhone.userId).length, 0);
    assert.equal(
      bobPhone.store.listCustomExercises(alicePhone.userId).length,
      0,
    );
    assert.equal(bobPhone.store.listReactions(alicePhone.userId).length, 0);
    assert.ok(
      bobPhone.store.listSets().every((s) => s.ownerId === bobPhone.userId),
      "no sets of alice's left",
    );
    // Bob's own reaction leaves his phone with Alice's workout.
    assert.deepEqual(bobPhone.store.listReactions(bobPhone.userId), []);
    assert.ok(
      bobPhone.store.getWorkout(bobWorkoutId),
      "bob keeps his own workout",
    );

    // And the reverse direction for Alice.
    await alicePhone.sync();
    assert.equal(alicePhone.store.listWorkouts(bobPhone.userId).length, 0);
    assert.equal(alicePhone.store.listReactions(bobPhone.userId).length, 0);
    assert.deepEqual(alicePhone.store.listReactions(alicePhone.userId), []);
    // The server removed both, so they don't come back with a new friendship.
    const left = await stack.db.query(
      "SELECT id::text FROM reactions WHERE id = ANY($1) AND removed",
      [[reactionId(bobPhone.userId, prSetId), aliceReactionToBobId]],
    );
    assert.equal(left.rows.length, 2);

    const fwd = await api<{ error: string }>(
      stack.baseUrl,
      "DELETE",
      `/v1/friends/${bobPhone.userId}`,
      {
        token: alicePhone.token as string,
      },
    );
    assert.equal(fwd.status, 404);
    assert.equal(fwd.body.error, "not_friends");
  });

  test("revoking a device closes its live socket with 4401 and blocks sync on 401", async () => {
    aliceTablet.connectLive();
    // Let the hello-triggered sync finish first, or it could push the op
    // below before the revoke lands.
    await waitFor("tablet hello nudge", () =>
      aliceTablet.nudges.find((n) => n.reason === "live_hello"),
    );
    await aliceTablet.settle();
    assert.equal(aliceTablet.live?.getStatus(), "connected");

    // An op the tablet hasn't pushed yet.
    await aliceTablet.write((tx, w) =>
      w.patchWorkout(tx, liveWorkoutId, { title: "Push B" }),
    );

    const res = await api(
      stack.baseUrl,
      "DELETE",
      `/v1/devices/${aliceTablet.deviceId}`,
      {
        token: alicePhone.token as string,
      },
    );
    assert.equal(res.status, 204);

    const closed = await waitFor(
      "tablet 4401",
      () => aliceTablet.terminal[0],
      3_000,
    );
    assert.deepEqual(closed, {
      reason: "unauthorized",
      code: WS_CLOSE_UNAUTHORIZED,
    });
    assert.equal(aliceTablet.live?.getStatus(), "stopped_terminal");

    const mark = wire.mark();
    const result = await aliceTablet.engine.runCycle();
    assert.equal(result.status, "blocked");
    assert.ok(
      result.status === "blocked" && result.block.kind === "unauthorized",
    );
    const sent = wire.since(mark, "alice-tablet");
    assert.ok(sent.length > 0);
    const last = sent[sent.length - 1];
    assert.equal(last?.status, 401);
    assert.deepEqual(last?.body, {
      error: "unauthorized",
      message: "Sign in again.",
    });
    assert.equal(
      aliceTablet.store.getOutbox().length,
      1,
      "outbox survives sign-out",
    );

    const devs = await api<{ devices: Array<{ id: Uuid }> }>(
      stack.baseUrl,
      "GET",
      "/v1/devices",
      {
        token: alicePhone.token as string,
      },
    );
    assert.ok(!devs.body.devices.some((d) => d.id === aliceTablet.deviceId));
  });

  test("a restored database (new epoch) forces reset and a clean full resync", async () => {
    await bobPhone.settle();
    const before = bobPhone.store
      .listWorkouts()
      .map((w) => w.id)
      .sort();
    const recomputes = bobPhone.recomputeCount;

    // A row the restored database no longer has. The client must drop it
    // during the reset, not just upsert the snapshot over it.
    const lostId = uuidv7();
    await bobPhone.write((tx, w) =>
      w.createBodyWeight(tx, lostId, { measuredAt: iso(), weightG: 80_000 }),
    );
    await bobPhone.sync();
    assert.equal(bobPhone.store.listBodyWeights().length, 1);
    await stack.db.query("DELETE FROM body_weights WHERE id = $1", [lostId]);

    await stack.db.query(
      "UPDATE server_meta SET epoch = gen_random_uuid() WHERE id = 1",
    );

    const mark = wire.mark();
    await bobPhone.sync();
    const pulls = wire
      .since(mark, "bob-phone", "/v1/sync/pull")
      .map((r) => r.body as PullResponse);
    assert.equal(pulls[0]?.reset, true, "first pull after restore says reset");
    assert.equal(pulls[pulls.length - 1]?.hasMore, false);

    const m = bobPhone.store.getMetadata();
    assert.equal(m.firstSyncDone, true);
    assert.equal(m.pendingPrRecompute, false);
    assert.equal(bobPhone.recomputeCount, recomputes + 1);
    assert.deepEqual(
      bobPhone.store
        .listWorkouts()
        .map((w) => w.id)
        .sort(),
      before,
    );
    assert.equal(bobPhone.store.listSets(bobWorkoutId).length, 1);
    assert.equal(
      bobPhone.store.listBodyWeights().length,
      0,
      "row missing from the restored server is dropped",
    );

    const mark2 = wire.mark();
    await bobPhone.sync();
    const next = wire.since(mark2, "bob-phone", "/v1/sync/pull")[0]?.body as
      | PullResponse
      | undefined;
    assert.equal(next?.reset, false);
  });
});
