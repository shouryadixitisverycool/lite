// Sync under bad networks. Each device talks to the real lite-server through
// its own fault-injecting proxy (chaos-proxy.ts), with production backoff and
// timeouts. Every scenario ends by checking that the model of what the user
// did, Postgres, the logging device, a friend's device and two freshly
// synced oracle devices all agree, that every outbox is empty, that every
// opId was applied exactly once, and that cursors sit at each owner's tip.
//
// Randomness (link jitter, which connections reset, backoff jitter) comes
// from LITE_CHAOS_SEED, so a failure replays with the same seed. Timing still
// varies with the machine, so the seed fixes the fault plan, not the clock.

import assert from "node:assert/strict";
import { appendFileSync } from "node:fs";
import { after, before, describe, test as nodeTest } from "node:test";
import {
  CLIENT_IDLE_TIMEOUT_MS,
  CLIENT_RESPONSE_START_TIMEOUT_MS,
  createFetchSyncTransport,
  HTTP_BACKOFF_BASE_MS,
  HTTP_BACKOFF_MAX_MS,
  LIVE_BACKOFF_BASE_MS,
  LIVE_BACKOFF_MAX_MS,
  libraryExerciseId,
  MAX_PUSH_OPS,
  type MemoryStoreState,
  PROTOCOL_VERSION,
  type PullResponse,
  type PushRequest,
  type PushResponse,
  type SyncOp,
  TARGET_PUSH_BYTES,
  type Uuid,
  uuidv7,
} from "../../packages/core/src/index.ts";
import {
  decodeCursor,
  Logger,
  Model,
  serverView,
  storeView,
} from "./chaos-model.ts";
import {
  ChaosProxy,
  type FiredFault,
  type LinkProfile,
  seededRandom,
} from "./chaos-proxy.ts";
import {
  api,
  Device,
  type DeviceOptions,
  type Session,
  WireLog,
  type WireRecord,
} from "./client.ts";
import { type Stack, startStack } from "./harness.ts";

const databaseUrl = process.env.LITE_TEST_DATABASE_URL;
const SEED = Number(process.env.LITE_CHAOS_SEED ?? "20261215");

// CI splits the scenarios across parallel jobs, balanced by runtime. Every
// scenario has a shard here; LITE_CHAOS_SHARD=1..4 runs one shard and skips
// the rest, and unset runs them all. Each shard repeats the setup in before()
// and runs its scenarios in file order.
const SHARD_OF: Record<string, number> = {
  "a whole workout logged while the connection flaps": 1,
  "a delete on the tablet beats the phone's offline edits, with the response lost": 2,
  "Wi-Fi with no route: a blackholed link recovers after the response-start timeout": 2,
  "edits made while a pull of the same workout is in flight survive it": 3,
  "the server restarts mid-session, gracefully and by crash": 3,
  "a week offline, then a large outbox drains in size-capped batches": 4,
  "a live socket that dies silently is replaced and the missed nudges recovered": 4,
  "first sync of three years of history on a new device over a slow link": 4,
};
const CHAOS_SHARDS = 4;
for (const [name, shard] of Object.entries(SHARD_OF)) {
  if (!(Number.isInteger(shard) && shard >= 1 && shard <= CHAOS_SHARDS)) {
    throw new Error(
      `SHARD_OF["${name}"] must be 1..${CHAOS_SHARDS}, got ${shard}`,
    );
  }
}
const SHARD = process.env.LITE_CHAOS_SHARD
  ? Number(process.env.LITE_CHAOS_SHARD)
  : undefined;
if (
  SHARD !== undefined &&
  !(Number.isInteger(SHARD) && SHARD >= 1 && SHARD <= CHAOS_SHARDS)
) {
  throw new Error(
    `LITE_CHAOS_SHARD must be 1..${CHAOS_SHARDS}, got ${process.env.LITE_CHAOS_SHARD}`,
  );
}

const registered = new Set<string>();

/** node:test's test(), skipped unless the scenario is in this shard. */
function test(name: string, fn: () => Promise<void>): void {
  registered.add(name);
  const shard = SHARD_OF[name];
  if (shard === undefined) {
    throw new Error(`chaos scenario "${name}" has no shard in SHARD_OF`);
  }
  const skip =
    SHARD !== undefined && SHARD !== shard ? `runs in shard ${shard}` : false;
  nodeTest(name, { skip }, fn);
}
const PASSWORD = "correct horse battery staple";

const BENCH = libraryExerciseId("Barbell_Bench_Press_-_Medium_Grip");
const SQUAT = libraryExerciseId("Barbell_Squat");
const ROW = libraryExerciseId("Bent_Over_Barbell_Row");
const DEADLIFT = libraryExerciseId("Barbell_Deadlift");
const OHP = libraryExerciseId("Standing_Military_Press");

/** The server pings every second, so a 3 s silence means the link is dead. */
const SERVER_PING_INTERVAL = "1s";
const HEARTBEAT_MS = 3_000;

/** Recovery longer than this is flagged in the report. */
const SLOW_RECOVERY_MS = 3_000;

/** Gym Wi-Fi: slow, jittery, drops packets and the odd connection. */
const GYM_LINK: Partial<LinkProfile> = {
  latencyMs: 300,
  jitterMs: 200,
  bandwidthBps: 128 * 1024,
  stallChance: 0.03,
  stallMs: 1_200,
  resetChance: 0.1,
};
/** A friend at home on decent broadband. */
const HOME_LINK: Partial<LinkProfile> = { latencyMs: 40, jitterMs: 20 };

/** Production client settings: backoff, timeouts. Only the heartbeat is short. */
function prodOptions(seed: number, url: string): DeviceOptions {
  return {
    url,
    random: seededRandom(seed),
    backoffBaseMs: HTTP_BACKOFF_BASE_MS,
    backoffMaxMs: HTTP_BACKOFF_MAX_MS,
    liveBackoffBaseMs: LIVE_BACKOFF_BASE_MS,
    liveBackoffMaxMs: LIVE_BACKOFF_MAX_MS,
    heartbeatTimeoutMs: HEARTBEAT_MS,
  };
}

function iso(offsetMs = 0): string {
  return new Date(Date.now() + offsetMs).toISOString();
}

async function sleep(ms: number): Promise<void> {
  await new Promise((r) => setTimeout(r, ms));
}

async function until<T>(
  what: string,
  check: () =>
    | T
    | null
    | undefined
    | false
    | Promise<T | null | undefined | false>,
  timeoutMs: number,
  intervalMs = 25,
): Promise<T> {
  const deadline = performance.now() + timeoutMs;
  for (;;) {
    const v = await check();
    if (v !== null && v !== undefined && v !== false) return v;
    if (performance.now() > deadline) {
      throw new Error(`timed out after ${timeoutMs}ms waiting for ${what}`);
    }
    await sleep(intervalMs);
  }
}

function same(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

interface Timing {
  scenario: string;
  fault: string;
  ms: number;
  /** Backoff the logging device waited between the fault and recovery. */
  backoffMs: number;
  note: string;
}

describe("sync under bad networks", {
  skip: databaseUrl ? false : "LITE_TEST_DATABASE_URL is not set",
}, () => {
  let stack: Stack;
  const wire = new WireLog();
  const devices: Device[] = [];
  const proxies: ChaosProxy[] = [];
  const timings: Timing[] = [];
  const model = new Model();

  let aliceSession: Session;
  let bobSession: Session;
  let aliceTabletSession: Session;
  let aliceOracleSession: Session;
  let bobOracleSession: Session;

  let alicePhone: Device;
  let aliceTablet: Device;
  let bobPhone: Device;
  let proxyA: ChaosProxy;
  let proxyB: ChaosProxy;
  let phoneLog: Logger;

  let oracleCount = 0;
  /** Alice's rev and distinct applied revs before any scenario ran. */
  const baseline = { rev: 0, distinctRevs: 0 };

  function device(
    name: string,
    session: Session,
    opts?: DeviceOptions,
  ): Device {
    const d = new Device(stack.baseUrl, wire, name, session, opts);
    devices.push(d);
    return d;
  }

  async function proxy(name: string, seed: number): Promise<ChaosProxy> {
    const p = new ChaosProxy(stack.port, seed, name);
    await p.start();
    proxies.push(p);
    return p;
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

  function aliceId(): Uuid {
    return aliceSession.user.id;
  }

  /**
   * Time the device actually sat in backoff since event `from`: each backoff
   * until the next cycle started. A retry that good news cut short counts
   * only the part it waited.
   */
  function backoffSince(d: Device, from: number): number {
    let ms = 0;
    const events = d.events.slice(from);
    events.forEach((e, i) => {
      if (e.type !== "cycle_backoff") return;
      const next = events
        .slice(i + 1)
        .find((n) => n.type === "cycle_started" || n.type === "cycle_backoff");
      ms += Math.min(e.delayMs, (next?.atMs ?? performance.now()) - e.atMs);
    });
    return ms;
  }

  function record(
    scenario: string,
    fault: string,
    ms: number,
    backoffMs: number,
    note = "",
  ): void {
    timings.push({ scenario, fault, ms, backoffMs, note });
  }

  /** The logging devices have nothing left to send and the friend matches. */
  function settled(loggers: Device[], friends: Device[]): boolean {
    for (const d of loggers) {
      if (d.store.getOutbox().length > 0) return false;
      if (!same(storeView(d.store, aliceId(), false), model.view(false))) {
        return false;
      }
    }
    const friendView = model.view(true);
    // The friend's store is compared unfiltered: a planned set that leaked
    // to Bob must show up as a difference, not be filtered away.
    for (const f of friends) {
      if (!same(storeView(f.store, aliceId(), false), friendView)) return false;
    }
    return true;
  }

  /**
   * Waits until the loggers and friends converge on the model, and returns
   * how long that took from `sinceMs`.
   */
  async function recover(
    what: string,
    sinceMs: number,
    loggers: Device[],
    friends: Device[],
    timeoutMs = 60_000,
  ): Promise<number> {
    // Views of a 10k-row store cost a few ms each; don't poll them flat out.
    const interval = model.sets.size > 2_000 ? 200 : 25;
    await until(
      `${what}: converge`,
      () => settled(loggers, friends),
      timeoutMs,
      interval,
    );
    return performance.now() - sinceMs;
  }

  /** Each owner's tip: `rev` for their own devices, `friend_rev` for friends. */
  async function revs(): Promise<Map<Uuid, { self: number; friend: number }>> {
    const r = await stack.db.query(
      "SELECT user_id, rev, friend_rev FROM sync_state",
    );
    return new Map(
      r.rows.map((x) => [
        x.user_id as Uuid,
        { self: Number(x.rev), friend: Number(x.friend_rev) },
      ]),
    );
  }

  async function epoch(): Promise<string> {
    const r = await stack.db.query("SELECT epoch FROM server_meta");
    return r.rows[0].epoch as string;
  }

  /** Every owner in the device's cursor is at that owner's current tip. */
  async function cursorAtTip(d: Device): Promise<boolean> {
    const meta = d.store.getMetadata();
    if (meta.cursor === null) return false;
    const c = decodeCursor(meta.cursor);
    const tip = await revs();
    if (c.e !== (await epoch())) return false;
    if (meta.owners.length === 0) return false;
    for (const o of meta.owners) {
      const at = tip.get(o.userId)?.[o.self ? "self" : "friend"] ?? 0;
      if ((c.o[o.userId] ?? 0) !== at) return false;
    }
    return true;
  }

  function entityDump(s: MemoryStoreState): unknown {
    const sorted = <V extends { id: string }>(m: Map<string, V>) =>
      [...m.values()].sort((a, b) => a.id.localeCompare(b.id));
    return {
      profiles: sorted(s.profiles),
      workouts: sorted(s.workouts),
      entries: sorted(s.entries),
      sets: sorted(s.sets),
      customExercises: sorted(s.customExercises),
      routineFolders: sorted(s.routineFolders),
      routines: sorted(s.routines),
      bodyWeights: sorted(s.bodyWeights),
      reactions: sorted(s.reactions),
      comments: sorted(s.comments),
      owners: s.metadata.owners,
    };
  }

  /** Push requests and results the given devices sent, in order. */
  function pushes(names: string[]): WireRecord[] {
    return wire.records.filter(
      (r) => names.includes(r.device) && r.path === "/v1/sync/push",
    );
  }

  /**
   * The full end-of-scenario check. Fails with a specific message for each
   * way the data could be wrong.
   */
  async function assertAllAgree(
    label: string,
    loggers: Device[],
    friends: Device[],
  ): Promise<void> {
    await until(
      `${label}: converge`,
      () => settled(loggers, friends),
      60_000,
      model.sets.size > 2_000 ? 200 : 25,
    );
    for (const d of [...loggers, ...friends]) {
      await until(
        `${label}: ${d.name} cursor at tip`,
        () => cursorAtTip(d),
        30_000,
      );
    }

    const expected = model.view(false);
    assert.deepEqual(
      await serverView(stack.db, aliceId(), false),
      expected,
      `${label}: Postgres matches what Alice did`,
    );
    for (const d of loggers) {
      assert.deepEqual(
        storeView(d.store, aliceId(), false),
        expected,
        `${label}: ${d.name} store`,
      );
      assert.equal(
        d.store.getOutbox().length,
        0,
        `${label}: ${d.name} outbox drained`,
      );
      assert.deepEqual(
        d.store.getSyncErrors(),
        [],
        `${label}: ${d.name} sync errors`,
      );
    }
    for (const f of friends) {
      // Unfiltered: anything beyond Alice's completed sets is a leak or a
      // row that should have gone.
      assert.deepEqual(
        storeView(f.store, aliceId(), false),
        model.view(true),
        `${label}: ${f.name} sees exactly Alice's completed sets`,
      );
      assert.deepEqual(
        f.store
          .listSets()
          .filter((x) => x.ownerId === aliceId() && x.completedAt === null)
          .map((x) => x.id),
        [],
        `${label}: ${f.name} holds none of Alice's planned sets`,
      );
      assert.equal(f.store.getOutbox().length, 0, `${label}: ${f.name} outbox`);
      assert.deepEqual(
        f.store.getSyncErrors(),
        [],
        `${label}: ${f.name} sync errors`,
      );
    }

    // Deleting a workout or entry cascades: no live child under a dead parent.
    const orphans = await stack.db.query(
      `SELECT
         (SELECT count(*)::int FROM exercise_entries e JOIN workouts w ON w.id = e.workout_id
           WHERE w.deleted AND NOT e.deleted) AS entries,
         (SELECT count(*)::int FROM sets s JOIN exercise_entries e ON e.id = s.entry_id
           JOIN workouts w ON w.id = s.workout_id
           WHERE (w.deleted OR e.deleted) AND NOT s.deleted) AS sets`,
    );
    assert.deepEqual(
      orphans.rows[0],
      { entries: 0, sets: 0 },
      `${label}: orphaned rows`,
    );

    // Every op Alice created reached the server exactly once, with the
    // outcome the scenario expects, and nothing else did.
    const applied = await stack.db.query(
      "SELECT op_id, status FROM applied_ops WHERE user_id = $1",
      [aliceId()],
    );
    const status = new Map<string, string>(
      applied.rows.map((r) => [r.op_id as string, r.status as string]),
    );
    const wrong = model.opIds.filter(
      (id) =>
        status.get(id) !==
        (model.rejectedOpIds.has(id) ? "rejected" : "applied"),
    );
    assert.deepEqual(wrong, [], `${label}: ops with the wrong server outcome`);
    assert.equal(
      status.size,
      new Set(model.opIds).size,
      `${label}: the server recorded ops nobody wrote`,
    );

    // Each push that applies anything takes exactly one new rev. If a retry
    // re-applied a committed op, the rev would move with no new applied row.
    const revNow = (await revs()).get(aliceId())?.self ?? 0;
    const distinct = await stack.db.query(
      "SELECT count(DISTINCT rev)::int AS n FROM applied_ops WHERE user_id = $1 AND status = 'applied'",
      [aliceId()],
    );
    assert.equal(
      revNow - baseline.rev,
      distinct.rows[0].n - baseline.distinctRevs,
      `${label}: Alice's rev moved without new applied ops`,
    );

    // Across every push response: each op gets one acknowledged answer. A
    // repeat answer (`duplicate`, or the same rejection) is only allowed when
    // every earlier attempt for that op was lost before a 200.
    const acked = new Set<string>();
    const appliedRevs = new Map<string, number>();
    const lostAttempt = new Set<string>();
    for (const r of pushes([
      "alice-phone",
      "alice-tablet",
      "alice-new",
      "alice-seed",
    ])) {
      const ops = (r.requestBody as PushRequest | undefined)?.ops ?? [];
      if (r.status !== 200) {
        for (const op of ops) lostAttempt.add(op.opId);
        continue;
      }
      for (const res of (r.body as PushResponse).results) {
        assert.ok(
          !acked.has(res.opId),
          `${label}: ${res.opId} was sent again after a 200 (${res.status})`,
        );
        acked.add(res.opId);
        if (res.status === "applied") {
          // A re-applied op would report the new rev; its row keeps the old.
          appliedRevs.set(res.opId, (r.body as PushResponse).rev);
        }
        if (res.status === "duplicate") {
          assert.ok(
            lostAttempt.has(res.opId),
            `${label}: ${res.opId} came back duplicate without a lost attempt`,
          );
        } else if (res.status === "rejected") {
          assert.ok(
            model.rejectedOpIds.has(res.opId),
            `${label}: unexpected rejection: ${JSON.stringify(res)}`,
          );
        }
      }
    }

    const stored = await stack.db.query(
      "SELECT op_id, rev FROM applied_ops WHERE user_id = $1 AND status = 'applied'",
      [aliceId()],
    );
    const storedRev = new Map<string, number>(
      stored.rows.map((x) => [x.op_id as string, Number(x.rev)]),
    );
    const restamped = [...appliedRevs].filter(
      ([id, rev]) => storedRev.get(id) !== rev,
    );
    assert.deepEqual(
      restamped,
      [],
      `${label}: an applied op reported a rev its row doesn't have`,
    );

    // A fresh install on a clean link must see exactly what the chaos devices see.
    for (const [d, session] of [
      ...loggers.map((x) => [x, aliceOracleSession] as const),
      ...friends.map((x) => [x, bobOracleSession] as const),
    ]) {
      oracleCount += 1;
      const oracle = device(`oracle-${oracleCount}`, session);
      await oracle.sync();
      assert.deepEqual(
        entityDump(d.store.snapshot()),
        entityDump(oracle.store.snapshot()),
        `${label}: ${d.name} matches a fresh full sync`,
      );
      assert.deepEqual(
        decodeCursor(d.store.getMetadata().cursor as string),
        decodeCursor(oracle.store.getMetadata().cursor as string),
        `${label}: ${d.name} cursor matches a fresh full sync`,
      );
    }
  }

  /** Waits for the failed exchange a fault caused to show up in the wire log. */
  async function failedRecord(
    deviceName: string,
    path: string,
    after: number,
  ): Promise<WireRecord> {
    return until(
      `${deviceName} failed ${path}`,
      () =>
        wire.records
          .slice(after)
          .find(
            (r) => r.device === deviceName && r.path === path && r.status === 0,
          ),
      30_000,
    );
  }

  /** Statuses from the first 200 push (after `mark`) that carried these ops. */
  async function firstAck(
    opIds: string[],
    mark: number,
  ): Promise<Map<string, string>> {
    const r = await until(
      "the lost ops acknowledged",
      () =>
        wire.records
          .slice(mark)
          .find(
            (x) =>
              x.path === "/v1/sync/push" &&
              x.status === 200 &&
              (x.requestBody as PushRequest).ops.some((o) =>
                opIds.includes(o.opId),
              ),
          ),
      30_000,
    );
    const by = new Map(
      (r.body as PushResponse).results.map((x) => [x.opId, x.status as string]),
    );
    return new Map(opIds.map((id) => [id, by.get(id) ?? "missing"]));
  }

  before(async () => {
    // A renamed scenario would leave a stale entry, and its shard would run
    // one scenario fewer without saying so.
    const stale = Object.keys(SHARD_OF).filter((n) => !registered.has(n));
    assert.deepEqual(stale, [], "SHARD_OF names scenarios that don't exist");
    stack = await startStack(databaseUrl as string, {
      env: { LITE_LIVE_PING_INTERVAL: SERVER_PING_INTERVAL },
    });

    const alice = await api<Session>(stack.baseUrl, "POST", "/v1/register", {
      body: {
        inviteCode: await stack.adminInvite(),
        username: "alice",
        password: PASSWORD,
        device: { name: "Alice Phone", platform: "ios" },
      },
    });
    assert.equal(alice.status, 201, JSON.stringify(alice.body));
    aliceSession = alice.body;
    const inv = await api<{ code: string }>(
      stack.baseUrl,
      "POST",
      "/v1/server-invites",
      {
        token: aliceSession.token,
      },
    );
    const bob = await api<Session>(stack.baseUrl, "POST", "/v1/register", {
      body: {
        inviteCode: inv.body.code,
        username: "bob",
        password: PASSWORD,
        device: { name: "Bob Phone", platform: "android" },
      },
    });
    assert.equal(bob.status, 201, JSON.stringify(bob.body));
    bobSession = bob.body;
    // Bob registered with Alice's server invite, which made them friends.
    aliceTabletSession = await login("alice", "Alice Tablet");
    aliceOracleSession = await login("alice", "Alice Oracle");
    bobOracleSession = await login("bob", "Bob Oracle");

    proxyA = await proxy("alice-phone", SEED + 1);
    proxyB = await proxy("bob-phone", SEED + 2);

    alicePhone = device(
      "alice-phone",
      aliceSession,
      prodOptions(SEED + 101, proxyA.url),
    );
    bobPhone = device(
      "bob-phone",
      bobSession,
      prodOptions(SEED + 102, proxyB.url),
    );
    // The tablet is on a clean link: it's the "other device" in LWW races.
    aliceTablet = device("alice-tablet", aliceTabletSession);
    phoneLog = new Logger(alicePhone, model);

    for (const d of [alicePhone, bobPhone]) {
      d.engine.start();
    }
    bobPhone.connectLive();
    await until(
      "first sync",
      () =>
        alicePhone.store.getMetadata().firstSyncDone &&
        bobPhone.store.getMetadata().firstSyncDone &&
        bobPhone.live?.getStatus() === "connected",
      10_000,
    );
    baseline.rev = (await revs()).get(aliceId())?.self ?? 0;
    const d = await stack.db.query(
      "SELECT count(DISTINCT rev)::int AS n FROM applied_ops WHERE user_id = $1 AND status = 'applied'",
      [aliceId()],
    );
    baseline.distinctRevs = d.rows[0].n;
  });

  after(async () => {
    for (const d of devices) {
      d.disconnectLive();
      d.engine.stop();
    }
    for (const p of proxies) await p.stop();
    if (stack) await stack.stop();

    const lines = [
      "",
      `Chaos recovery timings (seed ${SEED}). Time from network restored (or fault fired) until the friend's store is correct:`,
      `  ${"scenario".padEnd(26)} ${"fault".padEnd(44)} ${"recovery".padStart(9)} ${"backoff".padStart(8)}  note`,
    ];
    for (const t of timings) {
      const flag = t.ms > SLOW_RECOVERY_MS ? " SLOW" : "";
      lines.push(
        `  ${t.scenario.padEnd(26)} ${t.fault.padEnd(44)} ${`${t.ms.toFixed(0)}ms`.padStart(9)} ${`${t.backoffMs.toFixed(0)}ms`.padStart(8)}  ${t.note}${flag}`,
      );
    }
    for (const p of proxies) {
      lines.push(
        `  proxy ${p.name}: ${p.stats.connections} connections, ${p.stats.resets} reset, ${p.stats.refused} refused, ${p.fired.length} armed faults fired`,
      );
    }
    console.log(lines.join("\n"));
    const summary = process.env.GITHUB_STEP_SUMMARY;
    if (summary && timings.length > 0) {
      const md = [
        `### Chaos recovery timings (seed ${SEED})`,
        "",
        "| Scenario | Fault | Recovery | Backoff waited | Note |",
        "|---|---|---:|---:|---|",
        ...timings.map(
          (t) =>
            `| ${t.scenario} | ${t.fault} | ${t.ms.toFixed(0)} ms${t.ms > SLOW_RECOVERY_MS ? " ⚠️" : ""} | ${t.backoffMs.toFixed(0)} ms | ${t.note} |`,
        ),
        "",
      ];
      appendFileSync(summary, md.join("\n"));
    }
  });

  test("a whole workout logged while the connection flaps", async () => {
    const S = "flapping workout";
    proxyA.setLink(GYM_LINK);
    proxyB.setLink(HOME_LINK);
    const startedAt = iso(-45 * 60_000);
    const wid = await phoneLog.startWorkout("Push", startedAt);
    const setIds: Uuid[] = [];
    for (const [i, ex] of [BENCH, OHP, ROW].entries()) {
      const { setIds: ids } = await phoneLog.addExercise(
        wid,
        ex,
        i,
        [0, 1, 2, 3].map(() => ({
          weightG: 60_000 + i * 10_000,
          reps: 8,
          completedAt: null,
        })),
      );
      setIds.push(...ids);
    }
    let t = performance.now();
    await recover(S, t, [alicePhone], [bobPhone]);
    record(S, "baseline: start workout on gym link", performance.now() - t, 0);

    const done = (k: number) => iso(-40 * 60_000 + k * 120_000);
    const sid = (k: number) => setIds[k] as Uuid;

    // Set 0, 1: plain logging on the bad link, random resets and stalls only.
    for (const k of [0, 1]) {
      const ev = alicePhone.events.length;
      t = performance.now();
      await phoneLog.completeSet(sid(k), done(k));
      await recover(S, t, [alicePhone], [bobPhone]);
      record(
        S,
        `set ${k}: random link faults`,
        performance.now() - t,
        backoffSince(alicePhone, ev),
      );
    }

    // Set 2: the upload is cut halfway through the body. Nothing commits.
    // Random resets are off here: a reset on the retry's response would make
    // the next answer `duplicate` and look like the cut had committed.
    {
      proxyA.setLink({ ...GYM_LINK, resetChance: 0 });
      const ev = alicePhone.events.length;
      const mark = wire.mark();
      const fired = proxyA.armHttp({
        method: "POST",
        path: "/v1/sync/push",
        phase: "mid-upload",
      });
      await phoneLog.completeSet(sid(2), done(2));
      const f = await fired;
      const lost = await failedRecord("alice-phone", "/v1/sync/push", mark);
      const lostIds = ((lost.requestBody as PushRequest).ops ?? []).map(
        (o) => o.opId,
      );
      await recover(S, f.atMs, [alicePhone], [bobPhone]);
      // Had the cut push committed, the retry would say `duplicate`.
      assert.deepEqual(
        [...(await firstAck(lostIds, mark)).values()],
        lostIds.map(() => "applied"),
        "a half-uploaded push commits nothing",
      );
      proxyA.setLink(GYM_LINK);
      record(
        S,
        "set 2: reset mid-upload",
        performance.now() - f.atMs,
        backoffSince(alicePhone, ev),
      );
    }

    // Set 3 + a title edit: the server commits, the response is lost. While
    // the phone is cut off, the tablet renames the workout. The phone's retry
    // must come back `duplicate` and must not put its older title back.
    {
      await until(
        "alice idle before set 3 batch",
        () => alicePhone.engine.getState().status === "idle",
        10_000,
      );
      const ev = alicePhone.events.length;
      const mark = wire.mark();
      phoneLog.trigger = false;
      await phoneLog.completeSet(sid(3), done(3));
      await phoneLog.patchWorkoutTitle(wid, "Push (phone)");
      phoneLog.trigger = true;
      const fired = proxyA.armHttp({
        method: "POST",
        path: "/v1/sync/push",
        phase: "after-commit",
      });
      alicePhone.engine.trigger("local_write");
      await fired;
      proxyA.setOffline("refuse");
      const lost = await failedRecord("alice-phone", "/v1/sync/push", mark);
      const lostIds = ((lost.requestBody as PushRequest).ops ?? []).map(
        (o) => o.opId,
      );
      assert.ok(lostIds.length >= 2, `lost push carried ${lostIds.length} ops`);
      const committed = await stack.db.query(
        "SELECT op_id, rev FROM applied_ops WHERE user_id = $1 AND op_id = ANY($2::uuid[]) AND status = 'applied'",
        [aliceId(), lostIds],
      );
      assert.equal(
        committed.rows.length,
        lostIds.length,
        "the server committed the push before the reset",
      );
      const revAtCommit = (await revs()).get(aliceId())?.self;

      await aliceTablet.sync();
      const tabletLog = new Logger(aliceTablet, model, false);
      await tabletLog.patchWorkoutTitle(wid, "Push (tablet)");
      await aliceTablet.sync();
      const revAfterTablet = (await revs()).get(aliceId())?.self;
      assert.equal(revAfterTablet, (revAtCommit ?? 0) + 1);

      const back = performance.now();
      proxyA.setOnline();
      await recover(S, back, [alicePhone, aliceTablet], [bobPhone]);
      // The tablet only learns about the phone's later ops when it pulls.
      await aliceTablet.sync();
      record(
        S,
        "set 3: reset after commit, before response",
        performance.now() - back,
        backoffSince(alicePhone, ev),
        "no OS online event: waits out backoff",
      );

      const retry = pushes(["alice-phone"])
        .filter((r) => r.status === 200)
        .find((r) =>
          (r.requestBody as PushRequest).ops.some((o) =>
            lostIds.includes(o.opId),
          ),
        );
      assert.ok(retry, "the phone retried the lost push");
      for (const res of (retry.body as PushResponse).results) {
        if (lostIds.includes(res.opId)) {
          assert.equal(
            res.status,
            "duplicate",
            "a retry of a committed op is a no-op",
          );
        }
      }
      // The rev-vs-applied-ops check in assertAllAgree catches a retry that
      // re-applied instead of answering `duplicate`.
      assert.equal(model.workouts.get(wid)?.title, "Push (tablet)");
    }

    // Set 4: Alice's pull is cut mid-response. The push already landed.
    {
      await until(
        "alice idle before set 4 pull fault",
        () => alicePhone.engine.getState().status === "idle",
        10_000,
      );
      const ev = alicePhone.events.length;
      const pullMark = wire.mark();
      const fired = proxyA.armHttp({
        method: "GET",
        path: "/v1/sync/pull",
        phase: "mid-response",
      });
      await phoneLog.completeSet(sid(4), done(4));
      const f = await fired;
      await failedRecord("alice-phone", "/v1/sync/pull", pullMark);
      await recover(S, f.atMs, [alicePhone], [bobPhone]);
      // The push landed before the pull broke, so Bob is fine at once. What
      // has to recover is Alice's own pull: wait for her cursor to catch up.
      await until("alice cursor at tip", () => cursorAtTip(alicePhone), 30_000);
      record(
        S,
        "set 4: reset mid-response (Alice's pull)",
        performance.now() - f.atMs,
        backoffSince(alicePhone, ev),
      );
    }

    // Sets 5, 6: three seconds with no signal (connections refused), then the
    // signal comes back without an OS "online" event.
    {
      const ev = alicePhone.events.length;
      const refusedBefore = proxyA.stats.refused;
      proxyA.setOffline("refuse");
      await phoneLog.completeSet(sid(5), done(5));
      await sleep(1_500);
      await phoneLog.completeSet(sid(6), done(6), { reps: 7 });
      await sleep(1_500);
      assert.ok(
        proxyA.stats.refused > refusedBefore,
        "the phone tried to connect while offline and was refused",
      );
      const back = performance.now();
      proxyA.setOnline();
      await recover(S, back, [alicePhone], [bobPhone]);
      record(
        S,
        "sets 5-6: 3 s offline, no OS event",
        performance.now() - back,
        backoffSince(alicePhone, ev),
        "waits out backoff",
      );
    }

    // Set 7: the response stalls half-way and the socket goes half-open. Only
    // the client's 8 s idle timer gets the phone out. Set 8 is logged meanwhile.
    {
      const ev = alicePhone.events.length;
      const stallMark = wire.mark();
      const fired = proxyA.armHttp({
        method: "POST",
        path: "/v1/sync/push",
        phase: "stall-response",
      });
      await phoneLog.completeSet(sid(7), done(7));
      const f = await fired;
      await sleep(500);
      await phoneLog.completeSet(sid(8), done(8));
      await recover(S, f.atMs, [alicePhone], [bobPhone], 60_000);
      const ms = performance.now() - f.atMs;
      // The idle timer starts at the last chunk, a little before the freeze.
      assert.ok(
        ms >= CLIENT_IDLE_TIMEOUT_MS - 1_000,
        `half-open recovery took ${ms}ms, before the client's idle timer`,
      );
      // Idle timer, at most 1 s of backoff, then a push and pull on the gym
      // link, whose random resets can cost another retry or two. Under the old
      // single 15 s timeout this was 15.2 s at best.
      assert.ok(
        ms < CLIENT_IDLE_TIMEOUT_MS + 6_000,
        `half-open recovery took ${ms.toFixed(0)}ms`,
      );
      // The server had started answering, so it committed: the retry of the
      // stalled ops must be a no-op.
      const stalled = await failedRecord(
        "alice-phone",
        "/v1/sync/push",
        stallMark,
      );
      assert.match(
        stalled.error ?? "",
        /abort|timed out/i,
        "the stalled push timed out",
      );
      assert.ok(
        stalled.ms >= CLIENT_IDLE_TIMEOUT_MS - 500 &&
          stalled.ms < CLIENT_IDLE_TIMEOUT_MS + 2_000,
        `the idle timer gave up on the stalled push after ${stalled.ms.toFixed(0)}ms`,
      );
      const stalledIds = (stalled.requestBody as PushRequest).ops.map(
        (o) => o.opId,
      );
      assert.deepEqual(
        [...(await firstAck(stalledIds, stallMark)).values()],
        stalledIds.map(() => "duplicate"),
        "the stalled push had committed; its retry is a no-op",
      );
      record(
        S,
        "set 7: half-open socket mid-response",
        ms,
        backoffSince(alicePhone, ev),
        "8 s idle timer (was 15 s total)",
      );
    }

    // Set 9 edited twice (LWW within one device), set 1 deleted, then finish
    // (deletes the incomplete sets 10 and 11), all on the gym link.
    {
      const ev = alicePhone.events.length;
      t = performance.now();
      await phoneLog.completeSet(sid(9), done(9), { reps: 6 });
      await phoneLog.patchSet(sid(9), { reps: 5 });
      await phoneLog.patchSet(sid(9), { reps: 9, weightG: 82_500 });
      await phoneLog.deleteSet(sid(1));
      await phoneLog.finish(wid, iso());
      await recover(S, t, [alicePhone], [bobPhone]);
      record(
        S,
        "edits, delete, finish: random faults",
        performance.now() - t,
        backoffSince(alicePhone, ev),
      );
    }

    proxyA.setLink({});
    const w = model.workouts.get(wid);
    assert.ok(w?.finishedAt);
    assert.equal(
      [...model.sets.values()].filter((s) => s.workoutId === wid).length,
      9,
    );
    assert.equal(model.sets.get(sid(9))?.reps, 9);
    assert.equal(proxyA.armedCount, 0, "every armed fault fired");
    assert.ok(
      proxyA.stats.resets > 3,
      `random resets happened (${proxyA.stats.resets})`,
    );
    // The tablet has no sync loop running; it syncs when the user opens it.
    await until(
      "phone drained",
      () => alicePhone.store.getOutbox().length === 0,
      60_000,
    );
    await aliceTablet.sync();
    await assertAllAgree(S, [alicePhone, aliceTablet], [bobPhone]);
  });

  test("edits made while a pull of the same workout is in flight survive it", async () => {
    const S = "edits during a pull";
    proxyA.setLink({});
    proxyB.setLink(HOME_LINK);
    const wid = await phoneLog.startWorkout("Arms", iso(-25 * 60_000));
    const { entryId, setIds } = await phoneLog.addExercise(
      wid,
      ROW,
      0,
      [0, 1, 2, 3].map((k) => ({
        weightG: 30_000,
        reps: 12,
        completedAt: iso(-20 * 60_000 + k * 60_000),
      })),
    );
    await recover(S, performance.now(), [alicePhone], [bobPhone]);

    // The tablet edits the workout, so Alice's next pull carries a whole
    // server copy of it, from before the edits below.
    await aliceTablet.sync();
    const tabletLog = new Logger(aliceTablet, model, false);
    await tabletLog.patchSet(setIds[0] as Uuid, { reps: 11 });
    await aliceTablet.sync();

    // Slow link: the phone's pull is on the wire for over a second.
    proxyA.setLink({ latencyMs: 600 });
    const mark = wire.mark();
    const fired = proxyA.armHttp({
      method: "GET",
      path: "/v1/sync/pull",
      phase: "observe",
    });
    alicePhone.engine.trigger("manual_refresh");
    await fired;
    // Cut the push that follows the stale page. When it fires the page has
    // merged and nothing has reached the server, so the phone's store is
    // exactly what the merge left: that's where pending-op rules are judged.
    const cut = proxyA.armHttp({
      method: "POST",
      path: "/v1/sync/push",
      phase: "mid-upload",
    });
    // While it's in flight: add a set, edit one, delete one, un-tick one.
    const t = performance.now();
    const added = await phoneLog.addSet(wid, entryId, 4, {
      weightG: 32_500,
      reps: 8,
      completedAt: iso(),
    });
    await phoneLog.patchSet(setIds[1] as Uuid, { reps: 3 });
    await phoneLog.deleteSet(setIds[2] as Uuid);
    await phoneLog.uncompleteSet(setIds[3] as Uuid);
    assert.equal(
      wire.since(mark, "alice-phone", "/v1/sync/pull").length,
      0,
      "the edits were written while the pull was still in flight",
    );
    await cut;
    assert.deepEqual(
      storeView(alicePhone.store, aliceId(), false),
      model.view(false),
      "the stale page kept every pending edit",
    );
    await recover(S, t, [alicePhone], [bobPhone], 30_000);
    record(
      S,
      "4 local edits vs a stale page",
      performance.now() - t,
      0,
      "600 ms one-way link",
    );

    // Prove the race happened: the stale page was applied before the edits
    // were pushed, and it carried the old copy of the workout.
    const phoneRecords = wire.since(mark, "alice-phone");
    const staleIdx = phoneRecords.findIndex(
      (r) =>
        r.path === "/v1/sync/pull" &&
        r.status === 200 &&
        (r.body as PullResponse).workouts.some((w) => w.id === wid),
    );
    assert.ok(staleIdx >= 0, "a pull carried the workout");
    const stale = (
      phoneRecords[staleIdx]?.body as PullResponse | undefined
    )?.workouts.find((w) => w.id === wid);
    const staleSets =
      stale?.entries.flatMap((e) => e.sets.map((x) => x.id)) ?? [];
    assert.ok(
      staleSets.includes(setIds[2] as Uuid),
      "the page still had the deleted set",
    );
    assert.ok(!staleSets.includes(added), "the page lacked the new set");
    const pushIdx = phoneRecords.findIndex(
      (r) =>
        r.path === "/v1/sync/push" &&
        (r.requestBody as PushRequest).ops.some((o) => o.id === added),
    );
    assert.ok(
      pushIdx > staleIdx,
      "the edits were still pending when the page landed",
    );

    proxyA.setLink({});
    await aliceTablet.sync();
    await assertAllAgree(S, [alicePhone, aliceTablet], [bobPhone]);
  });

  test("a delete on the tablet beats the phone's offline edits, with the response lost", async () => {
    const S = "delete vs offline edit";
    proxyA.setLink({ latencyMs: 100, jitterMs: 50 });
    proxyB.setLink(HOME_LINK);
    const doomed = await phoneLog.startWorkout("Doomed", iso(-40 * 60_000));
    const { setIds } = await phoneLog.addExercise(doomed, BENCH, 0, [
      { weightG: 80_000, reps: 5, completedAt: iso(-35 * 60_000) },
      { weightG: 80_000, reps: 5, completedAt: null },
    ]);
    const kept = await phoneLog.startWorkout("Kept", iso(-30 * 60_000));
    await recover(S, performance.now(), [alicePhone], [bobPhone]);
    await aliceTablet.sync();

    // The phone loses signal and keeps logging into both workouts.
    proxyA.setOffline("refuse");
    const before = model.opIds.length;
    await phoneLog.completeSet(setIds[1] as Uuid, iso(-33 * 60_000));
    const doomedOps = model.opIds.slice(before);
    await phoneLog.addExercise(kept, SQUAT, 0, [
      { weightG: 100_000, reps: 3, completedAt: iso(-25 * 60_000) },
    ]);
    const keptOps = model.opIds.slice(before + doomedOps.length);
    for (const id of doomedOps) model.rejectedOpIds.add(id);

    // Meanwhile the tablet deletes the first workout.
    const tabletLog = new Logger(aliceTablet, model, false);
    await tabletLog.deleteWorkout(doomed);
    await aliceTablet.sync();

    // Back online; the push commits (one rejection, the rest applied) and
    // its response is lost.
    const ev = alicePhone.events.length;
    const mark = wire.mark();
    const fired = proxyA.armHttp({
      method: "POST",
      path: "/v1/sync/push",
      phase: "after-commit",
    });
    proxyA.setOnline();
    alicePhone.engine.trigger("online");
    const f = await fired;
    await recover(S, f.atMs, [alicePhone], [bobPhone]);
    record(
      S,
      "mixed push, response lost",
      performance.now() - f.atMs,
      backoffSince(alicePhone, ev),
    );

    // The retry gets the original answers: the same rejection, and
    // `duplicate` for what applied.
    const retry = await until(
      "retry acknowledged",
      () =>
        wire
          .since(mark, "alice-phone", "/v1/sync/push")
          .find((r) => r.status === 200),
      30_000,
    );
    const results = new Map(
      (retry.body as PushResponse).results.map((r) => [r.opId, r]),
    );
    for (const id of doomedOps) {
      const r = results.get(id);
      assert.ok(
        r?.status === "rejected" && r.code === "deleted",
        JSON.stringify(r),
      );
      assert.equal(r.deletedId, doomed);
    }
    for (const id of keptOps) {
      assert.equal(results.get(id)?.status, "duplicate");
    }
    assert.equal(alicePhone.store.getWorkout(doomed), null);
    assert.ok(
      alicePhone.events
        .slice(ev)
        .some((e) => e.type === "workoutDeletedElsewhere"),
      "the phone was told the workout was deleted elsewhere",
    );
    proxyA.setLink({});
    await aliceTablet.sync();
    await assertAllAgree(S, [alicePhone, aliceTablet], [bobPhone]);
  });

  test("a week offline, then a large outbox drains in size-capped batches", async () => {
    const S = "long offline";
    proxyA.setLink({ latencyMs: 150, jitterMs: 100, bandwidthBps: 256 * 1024 });
    proxyA.setOffline("refuse");
    // 2,000 three-byte characters: the longest note allowed, about 6 KiB.
    const longNote = "練".repeat(2_000);
    const rnd = seededRandom(SEED + 7);
    for (let day = 0; day < 8; day += 1) {
      const start = -(8 - day) * 86_400_000;
      const wid = await phoneLog.startWorkout(
        `Offline day ${day + 1}`,
        iso(start),
        {
          notes: longNote,
          finishedAt: iso(start + 3_600_000),
        },
      );
      for (let e = 0; e < 12; e += 1) {
        await phoneLog.addExercise(
          wid,
          [BENCH, SQUAT, ROW, DEADLIFT, OHP][e % 5] as Uuid,
          e,
          [0, 1].map((s) => ({
            weightG: 40_000 + Math.floor(rnd() * 80) * 1_250,
            reps: 3 + Math.floor(rnd() * 10),
            completedAt: iso(start + e * 240_000 + s * 90_000),
          })),
          longNote,
        );
      }
    }
    const queued = alicePhone.store.getOutbox().length;
    assert.ok(queued > (2 * MAX_PUSH_OPS) / 2, `${queued} ops queued`);
    await until(
      "phone backing off",
      () => alicePhone.engine.getState().status === "backoff",
      10_000,
    );
    const attemptsOffline = alicePhone.engine.getState().attempt;

    const mark = wire.mark();
    const ev = alicePhone.events.length;
    const fired = proxyA.armHttp({
      method: "POST",
      path: "/v1/sync/push",
      phase: "mid-upload",
      nth: 2,
    });
    const back = performance.now();
    proxyA.setOnline();
    // The OS reports the network change, which skips the backoff wait.
    alicePhone.engine.trigger("online");
    await fired;
    await recover(S, back, [alicePhone], [bobPhone], 120_000);
    record(
      S,
      `${queued} ops after offline (OS online event)`,
      performance.now() - back,
      backoffSince(alicePhone, ev),
      `${attemptsOffline} failed attempts while offline; 256 KiB/s link`,
    );

    const sent = wire.since(mark, "alice-phone", "/v1/sync/push");
    const ok = sent.filter((r) => r.status === 200);
    for (const r of ok) {
      assert.ok((r.pushOps ?? 0) <= MAX_PUSH_OPS, `push of ${r.pushOps} ops`);
      const bytes = Buffer.byteLength(JSON.stringify(r.requestBody));
      assert.ok(bytes <= TARGET_PUSH_BYTES, `push of ${bytes} bytes`);
      for (const res of (r.body as PushResponse).results) {
        assert.equal(
          res.status,
          "applied",
          "a cut upload committed nothing, so nothing is a duplicate",
        );
      }
    }
    // The byte cap, not the op cap, split these batches.
    const byteCapped = ok
      .slice(0, -1)
      .filter((r) => (r.pushOps ?? 0) < MAX_PUSH_OPS);
    assert.ok(
      byteCapped.length >= 2,
      `${byteCapped.length} batches split by size`,
    );
    // The cut batch went out again unchanged.
    const cut = sent.find((r) => r.status === 0);
    assert.ok(cut);
    const resent = ok.find((r) =>
      same(
        (r.requestBody as PushRequest).ops[0],
        (cut.requestBody as PushRequest).ops[0],
      ),
    );
    assert.ok(
      resent && same(resent.requestBody, cut.requestBody),
      "the cut batch was resent as-is",
    );

    proxyA.setLink({});
    await assertAllAgree(S, [alicePhone], [bobPhone]);
  });

  test("Wi-Fi with no route: a blackholed link recovers after the response-start timeout", async () => {
    const S = "no-route Wi-Fi";
    proxyA.setLink(HOME_LINK);
    const wid = await phoneLog.startWorkout("Pull", iso(-10 * 60_000));
    const { setIds } = await phoneLog.addExercise(wid, ROW, 0, [
      { weightG: 70_000, reps: 8, completedAt: iso(-60_000) },
    ]);
    await recover(S, performance.now(), [alicePhone], [bobPhone]);
    // recover() returns as soon as Alice's push commits and Bob pulls, while
    // Alice's trailing pull can still be in flight. Wait for her cycle to go
    // idle so setOffline("blackhole") traps the next push, not that pull.
    await until(
      "alice idle before 4 s blackhole",
      () => alicePhone.engine.getState().status === "idle",
      10_000,
    );

    const ev = alicePhone.events.length;
    const mark = wire.mark();
    proxyA.setOffline("blackhole");
    const holeAt = performance.now();
    await phoneLog.patchSet(setIds[0] as Uuid, { reps: 10 });
    // Shorter than the response-start timer, so the network is back while the
    // push still hangs on its dead connection. (Longer would race the retry
    // against setOnline: a retry sent into the blackhole hangs another 12 s.)
    await sleep(4_000);
    const back = performance.now();
    proxyA.setOnline();
    await recover(S, back, [alicePhone], [bobPhone], 60_000);
    const ms = performance.now() - back;
    // Prove the link really swallowed the request: it hung until the client
    // gave up, rather than failing fast.
    const hung = await failedRecord("alice-phone", "/v1/sync/push", mark);
    assert.match(hung.error ?? "", /abort|timed out/i, "the push timed out");
    assert.ok(
      hung.ms >= CLIENT_RESPONSE_START_TIMEOUT_MS - 500 &&
        hung.ms < CLIENT_RESPONSE_START_TIMEOUT_MS + 2_000,
      `the blackholed push failed after ${hung.ms.toFixed(0)}ms`,
    );
    assert.ok(
      performance.now() - holeAt >= CLIENT_RESPONSE_START_TIMEOUT_MS - 500,
    );
    // The rest of the 6 s timer, at most 1 s of backoff, one cycle on a home
    // link. Under the old 15 s timeout this took 11 s from the same point.
    assert.ok(ms < 6_000, `no-route recovery took ${ms.toFixed(0)}ms`);
    record(
      S,
      "4 s blackhole, no OS event",
      ms,
      backoffSince(alicePhone, ev),
      "push hung until the 6 s response-start timer",
    );

    // A longer blackhole (8 s): the first push times out at 6 s while the link
    // is still blackholed, and the retry starts into the blackhole around t=6-7 s
    // under the 2x scaled 12 s response-start timer. Recovery finishes once that
    // 12 s timer fires (~10-11 s after setOnline) and the third attempt lands.
    {
      // Wait for the 4 s blackhole cycle's trailing pull to finish before
      // blackholing again, so the 6 s timer hits this block's push rather than
      // an in-flight pull from above.
      await until(
        "alice idle before 8 s blackhole",
        () => alicePhone.engine.getState().status === "idle",
        10_000,
      );
      const ev2 = alicePhone.events.length;
      const mark2 = wire.mark();
      const hole2At = performance.now();
      proxyA.setOffline("blackhole");
      await phoneLog.patchSet(setIds[0] as Uuid, { reps: 11 });
      // Wait until retry #2 has actually started into the blackhole (and at
      // least 8 s has elapsed) so a slow CI runner can never restore the link
      // before the 2x scaled retry connects.
      await until(
        "retry #2 started in blackhole",
        () =>
          alicePhone.events.slice(ev2).filter((e) => e.type === "cycle_started")
            .length >= 2,
        15_000,
      );
      await sleep(Math.max(8_000 - (performance.now() - hole2At), 250));
      const back2 = performance.now();
      proxyA.setOnline();
      await recover(S, back2, [alicePhone], [bobPhone], 60_000);
      const ms2 = performance.now() - back2;
      // Wait for both aborted fetch() promises to reject into wire.records:
      // transport races against its timer, so push #3 can finish before
      // undici settles push #2's abort rejection.
      const hung = await until(
        "two timed-out pushes in 8 s blackhole",
        () => {
          const failed = wire
            .since(mark2, "alice-phone", "/v1/sync/push")
            .filter((r) => r.error !== null);
          return failed.length >= 2 ? failed : undefined;
        },
        10_000,
      );
      assert.equal(
        wire
          .since(mark2, "alice-phone", "/v1/sync/pull")
          .filter((r) => r.error !== null).length,
        0,
        "no trailing pull was trapped by the 8 s blackhole",
      );
      assert.match(hung[0]?.error ?? "", /abort|timed out/i);
      assert.ok(
        (hung[0]?.ms ?? 0) >= CLIENT_RESPONSE_START_TIMEOUT_MS - 500 &&
          (hung[0]?.ms ?? 0) < CLIENT_RESPONSE_START_TIMEOUT_MS + 2_000,
        `first blackholed push failed after ${hung[0]?.ms.toFixed(0)}ms`,
      );
      assert.match(hung[1]?.error ?? "", /abort|timed out/i);
      assert.ok(
        (hung[1]?.ms ?? 0) >= CLIENT_RESPONSE_START_TIMEOUT_MS * 2 - 500 &&
          (hung[1]?.ms ?? 0) < CLIENT_RESPONSE_START_TIMEOUT_MS * 2 + 2_000,
        `scaled retry failed after ${hung[1]?.ms.toFixed(0)}ms, expected ~12000ms`,
      );
      assert.ok(
        ms2 < CLIENT_RESPONSE_START_TIMEOUT_MS * 2 + 6_000,
        `long blackhole recovery took ${ms2.toFixed(0)}ms`,
      );
      record(
        S,
        "8 s blackhole, 2x scaled timer",
        ms2,
        backoffSince(alicePhone, ev2),
        "first push hit 6 s timer in blackhole; retry ran under 12 s scaled timer",
      );
    }

    await assertAllAgree(S, [alicePhone], [bobPhone]);
  });

  test("a live socket that dies silently is replaced and the missed nudges recovered", async () => {
    const S = "silent WebSocket drop";
    proxyA.setLink({});
    proxyB.setLink(HOME_LINK);
    await until(
      "bob live connected",
      () => bobPhone.live?.getStatus() === "connected",
      10_000,
    );

    // A healthy, idle socket must stay up well past the silence timeout.
    const idleFrom = performance.now();
    await sleep(HEARTBEAT_MS * 2 + 500);
    const churn = bobPhone.liveStatusLog.filter(
      (s) => s.atMs >= idleFrom && s.status === "reconnecting",
    );
    assert.equal(
      churn.length,
      0,
      `idle socket reconnected ${churn.length} times in ${HEARTBEAT_MS * 2 + 500}ms`,
    );

    // The NAT forgets the socket: no FIN, no RST, nothing.
    const nudgesBefore = bobPhone.nudges.length;
    const frozen = proxyB.freezeAll((c) => c.websocket);
    assert.equal(frozen, 1, "froze bob's live socket");
    const dropAt = performance.now();

    const wid = await phoneLog.startWorkout("Legs", iso(-20 * 60_000));
    await phoneLog.addExercise(
      wid,
      SQUAT,
      0,
      [0, 1, 2].map((k) => ({
        weightG: 100_000,
        reps: 5,
        completedAt: iso(-15 * 60_000 + k * 120_000),
      })),
    );
    await until(
      "alice pushed",
      () => alicePhone.store.getOutbox().length === 0,
      10_000,
    );
    const pushedAt = performance.now();
    // The nudge went into the dead socket. The silence timer started at the
    // last keepalive Bob heard, up to one ping interval before the drop, so
    // time from the drop isn't the proof. The proof is: at the moment Bob
    // notices the socket is dead, he still doesn't have the sets, although
    // Alice's push landed long enough before that a nudge would have arrived.
    const reconnectAt = await until(
      "bob notices the dead socket",
      () =>
        bobPhone.liveStatusLog.find(
          (x) => x.atMs > dropAt && x.status === "reconnecting",
        )?.atMs,
      HEARTBEAT_MS + 5_000,
      5,
    );
    assert.equal(
      bobPhone.store.getWorkout(wid),
      null,
      "bob heard nothing through the dead socket",
    );
    assert.ok(
      reconnectAt - pushedAt > 500,
      `alice's push landed ${(reconnectAt - pushedAt).toFixed(0)}ms before the reconnect`,
    );

    await recover(S, dropAt, [alicePhone], [bobPhone], 30_000);
    const ms = performance.now() - dropAt;
    record(
      S,
      "socket silently dropped, 3 s heartbeat",
      ms,
      0,
      `${(performance.now() - pushedAt).toFixed(0)}ms after the push`,
    );
    const hello = bobPhone.nudges
      .slice(nudgesBefore)
      .find((n) => n.reason === "live_hello" && n.atMs > dropAt);
    assert.ok(hello, "bob reconnected and pulled on hello");

    // A reset socket (RST) reconnects at once.
    await until(
      "bob live connected",
      () => bobPhone.live?.getStatus() === "connected",
      10_000,
    );
    assert.equal(
      proxyB.resetAll((c) => c.websocket),
      1,
    );
    const resetAt = performance.now();
    await phoneLog.addExercise(wid, SQUAT, 1, [
      { weightG: 110_000, reps: 3, completedAt: iso() },
    ]);
    await recover(S, resetAt, [alicePhone], [bobPhone], 30_000);
    record(
      S,
      "socket reset (RST)",
      performance.now() - resetAt,
      0,
      "live reconnect backoff",
    );
    await assertAllAgree(S, [alicePhone], [bobPhone]);
  });

  test("the server restarts mid-session, gracefully and by crash", async () => {
    const S = "server restart";
    proxyA.setLink({ latencyMs: 150, jitterMs: 100 });
    proxyB.setLink(HOME_LINK);
    alicePhone.connectLive();
    await until(
      "live up",
      () =>
        alicePhone.live?.getStatus() === "connected" &&
        bobPhone.live?.getStatus() === "connected",
      10_000,
    );

    const wid = await phoneLog.startWorkout("Restart day", iso(-30 * 60_000));
    const { setIds } = await phoneLog.addExercise(
      wid,
      DEADLIFT,
      0,
      [0, 1, 2, 3, 4, 5].map(() => ({
        weightG: 140_000,
        reps: 5,
        completedAt: null,
      })),
    );
    await recover(S, performance.now(), [alicePhone], [bobPhone]);

    // A phone that walked out of Wi-Fi leaves a half-open live socket behind.
    // A deploy must not wait the 5 s close handshake for it.
    const proxyE = await proxy("bob-gone", SEED + 6);
    const gone = device(
      "bob-gone",
      bobSession,
      prodOptions(SEED + 106, proxyE.url),
    );
    gone.connectLive();
    await until(
      "gone live",
      () => gone.live?.getStatus() === "connected",
      10_000,
    );
    // Only the live socket goes half-open; its hello pull may hold HTTP
    // connections too, which the phone simply abandons.
    assert.equal(
      proxyE.freezeAll((c) => c.websocket),
      1,
    );
    gone.disconnectLive();
    gone.engine.stop();

    for (const [i, signal] of (["SIGTERM", "SIGKILL"] as const).entries()) {
      const ev = alicePhone.events.length;
      const fired: Promise<FiredFault> = proxyA.armHttp({
        method: "POST",
        path: "/v1/sync/push",
        phase: "observe",
      });
      await phoneLog.completeSet(
        setIds[i * 3] as Uuid,
        iso(-20 * 60_000 + i * 300_000),
      );
      await fired;
      // The push is on the wire. Restart under it, and log while it's down.
      const restarting = stack.restart(signal);
      await phoneLog.completeSet(
        setIds[i * 3 + 1] as Uuid,
        iso(-19 * 60_000 + i * 300_000),
      );
      const { downMs } = await restarting;
      if (signal === "SIGTERM") {
        assert.ok(
          downMs < 3_000,
          `graceful restart took ${downMs.toFixed(0)}ms with a half-open socket`,
        );
      }
      const ready = performance.now();
      await recover(S, ready, [alicePhone], [bobPhone], 60_000);
      record(
        S,
        `${signal} during a push`,
        performance.now() - ready,
        backoffSince(alicePhone, ev),
        `server down ${downMs.toFixed(0)}ms; client and live backoff`,
      );
    }

    // Let Alice's live socket finish reconnecting from the SIGKILL round before
    // starting the 15 s outage, so its hello isn't confused with the outage's
    // and its once-per-streak reconnect kick is armed.
    await until(
      "alice live connected before 15 s outage",
      () =>
        alicePhone.live?.getStatus() === "connected" &&
        alicePhone.live.getAttempt() === 0,
      10_000,
    );

    // A 15 s outage: long enough for Alice's engine and live socket to build
    // up backoff while she logs a set. When the server is back, whichever of
    // the two gets through first must pull the other along. Before, a live
    // hello left the engine waiting on its retry timer.
    {
      const ev = alicePhone.events.length;
      const mark = wire.mark();
      const nudgesBefore = alicePhone.nudges.length;
      const restarting = stack.restart("SIGTERM", 15_000);
      await sleep(1_000);
      await phoneLog.completeSet(setIds[2] as Uuid, iso(-10 * 60_000));
      await restarting;
      const ready = performance.now();
      const state = alicePhone.engine.getState();
      const timerLeft =
        state.nextRetryAtMs !== null ? state.nextRetryAtMs - Date.now() : 0;
      await recover(S, ready, [alicePhone], [bobPhone], 90_000);
      const ms = performance.now() - ready;
      const okPush = wire
        .since(mark, "alice-phone", "/v1/sync/push")
        .find((r) => r.status === 200);
      assert.ok(okPush, "alice pushed after the outage");
      const pushStart = okPush.endMs - okPush.ms;
      // The hello from the SIGKILL round's reconnect can land just after
      // nudgesBefore was read, since the socket reports connected before
      // the hello arrives. Nothing answers during the 15 s outage, so only
      // a hello from the last few seconds before ready, or later, is the
      // one the outage produced.
      const hello = await until(
        "alice live hello after the outage",
        () =>
          alicePhone.nudges
            .slice(nudgesBefore)
            .find((n) => n.reason === "live_hello" && n.atMs > ready - 5_000),
        60_000,
      );
      assert.ok(
        Math.abs(pushStart - hello.atMs) < 1_500,
        `alice's first push after the outage started ${(pushStart - ready).toFixed(0)}ms and her live hello came ${(hello.atMs - ready).toFixed(0)}ms after the server was back: one channel waited on its own timer`,
      );
      record(
        S,
        "15 s outage, SIGTERM",
        ms,
        backoffSince(alicePhone, ev),
        `engine timer had ${(timerLeft / 1000).toFixed(1)} s left at restart; push +${(pushStart - ready).toFixed(0)}ms, hello +${(hello.atMs - ready).toFixed(0)}ms`,
      );
    }

    // After the restart the hub reloaded friendships: a push nudges Bob again.
    await until(
      "live back",
      () => bobPhone.live?.getStatus() === "connected",
      30_000,
    );
    const nudges = bobPhone.nudges.length;
    const t = performance.now();
    await phoneLog.completeSet(setIds[5] as Uuid, iso());
    await recover(S, t, [alicePhone], [bobPhone]);
    assert.ok(
      bobPhone.nudges
        .slice(nudges)
        .some(
          (n) => n.reason === "live_changed" && n.owners.includes(aliceId()),
        ),
      "bob got a changed nudge after the restart",
    );
    record(
      S,
      "first push after restart",
      performance.now() - t,
      0,
      "leading-edge live changed, then pull",
    );
    alicePhone.disconnectLive();
    await assertAllAgree(S, [alicePhone], [bobPhone]);
  });

  test("first sync of three years of history on a new device over a slow link", async () => {
    const S = "first sync, 3 years";
    // Seed three years of Alice's history straight through the transport.
    // A device would do: MemorySyncStore clones its whole state per
    // transaction, which turns 10k rows into minutes of CPU.
    const rnd = seededRandom(SEED + 3);
    const lifts = [BENCH, SQUAT, ROW, DEADLIFT, OHP];
    const days = 3 * 365;
    const ops: SyncOp[] = [];
    const op = (
      entity: SyncOp["entity"],
      id: Uuid,
      fields: Record<string, unknown>,
    ) => {
      const opId = uuidv7();
      model.opIds.push(opId);
      ops.push({ opId, entity, id, kind: "upsert", fields } as SyncOp);
    };
    for (let d = 0; d < days; d += 2.4) {
      const start = -(days - d + 30) * 86_400_000;
      const wid = uuidv7();
      const w = {
        title: `Session ${Math.floor(d)}`,
        startedAt: iso(start),
        finishedAt: iso(start + 4_000_000),
      };
      op("workout", wid, w);
      model.workouts.set(wid, { id: wid, notes: null, ...w });
      for (let e = 0; e < 5; e += 1) {
        const eid = uuidv7();
        op("exerciseEntry", eid, {
          workoutId: wid,
          exerciseId: lifts[e],
          position: e,
        });
        model.entries.set(eid, {
          id: eid,
          workoutId: wid,
          exerciseId: lifts[e] as Uuid,
          position: e,
          notes: null,
        });
        for (let k = 0; k < 3; k += 1) {
          const sid = uuidv7();
          const set = {
            position: k,
            weightG: 40_000 + Math.floor(rnd() * 100) * 1_250,
            reps: 1 + Math.floor(rnd() * 12),
            completedAt: iso(start + e * 600_000 + k * 150_000),
          };
          op("set", sid, {
            workoutId: wid,
            entryId: eid,
            type: "normal",
            ...set,
          });
          model.sets.set(sid, {
            id: sid,
            workoutId: wid,
            entryId: eid,
            ...set,
          });
        }
      }
    }
    const seeder = createFetchSyncTransport({
      baseUrl: stack.baseUrl,
      getToken: () => aliceOracleSession.token,
      fetch: wire.fetchFor("alice-seed"),
    });
    for (let i = 0; i < ops.length; i += MAX_PUSH_OPS) {
      const res = await seeder.push(
        { ops: ops.slice(i, i + MAX_PUSH_OPS) },
        PROTOCOL_VERSION,
      );
      assert.ok(res.ok, JSON.stringify(res));
      assert.ok(
        res.data.results.every((r) => r.status === "applied"),
        "seed batch applied",
      );
    }
    const rows = model.workouts.size + model.entries.size + model.sets.size;

    const proxyC = await proxy("alice-new", SEED + 4);
    const proxyD = await proxy("bob-new", SEED + 5);
    const slow: Partial<LinkProfile> = {
      latencyMs: 300,
      jitterMs: 200,
      bandwidthBps: 256 * 1024,
      stallChance: 0.03,
      stallMs: 1_200,
    };
    proxyC.setLink(slow);
    proxyD.setLink(slow);
    const aliceNew = device(
      "alice-new",
      await login("alice", "Alice New Phone"),
      prodOptions(SEED + 104, proxyC.url),
    );
    const bobNew = device(
      "bob-new",
      await login("bob", "Bob New Tablet"),
      prodOptions(SEED + 105, proxyD.url),
    );

    const faults = [
      proxyC.armHttp({
        method: "GET",
        path: "/v1/sync/pull",
        phase: "mid-response",
        nth: 3,
      }),
      proxyC.armHttp({
        method: "GET",
        path: "/v1/sync/pull",
        phase: "after-commit",
        nth: 5,
      }),
      proxyD.armHttp({
        method: "GET",
        path: "/v1/sync/pull",
        phase: "mid-response",
        nth: 2,
      }),
      proxyD.armHttp({
        method: "GET",
        path: "/v1/sync/pull",
        phase: "mid-upload",
        nth: 6,
      }),
    ];

    // Alice logs a set on the new phone while its first sync is still running.
    const newLog = new Logger(aliceNew, model);
    let loggedDuringFirstSync = false;
    const logging = until(
      "alice-new first page",
      () => aliceNew.events.some((e) => e.type === "pull_progress"),
      60_000,
    ).then(async () => {
      const wid = await newLog.startWorkout(
        "Logged during first sync",
        iso(-5 * 60_000),
      );
      await newLog.addExercise(wid, BENCH, 0, [
        { weightG: 50_000, reps: 10, completedAt: iso(-60_000) },
      ]);
      loggedDuringFirstSync = !aliceNew.store.getMetadata().firstSyncDone;
    });

    const t0 = performance.now();
    aliceNew.engine.start();
    bobNew.engine.start();
    bobNew.connectLive();
    await Promise.all(faults);
    await logging;
    assert.ok(
      loggedDuringFirstSync,
      "the set was logged before first sync finished",
    );
    await recover(S, t0, [aliceNew], [bobNew, bobPhone], 120_000);
    const ms = performance.now() - t0;

    for (const d of [aliceNew, bobNew]) {
      const pulls = wire.records.filter(
        (r) => r.device === d.name && r.path === "/v1/sync/pull",
      );
      const pages = pulls.filter(
        (r) =>
          r.status === 200 &&
          (r.body as { hasMore?: boolean })?.hasMore !== undefined,
      );
      assert.ok(
        pages.length >= Math.floor(rows / 1_000),
        `${d.name}: ${pages.length} pages for ${rows} rows`,
      );
      // A reset mid-page resumes from the same cursor. It never starts over.
      const fresh = pulls.filter(
        (r) => r.status === 200 && !r.url.includes("cursor="),
      );
      assert.equal(
        fresh.length,
        1,
        `${d.name}: only one cursorless pull succeeded`,
      );
      for (const [i, r] of pulls.entries()) {
        if (r.status !== 0) continue;
        const next = pulls[i + 1];
        assert.ok(next, `${d.name}: the failed pull was retried`);
        assert.equal(
          next.url,
          r.url,
          `${d.name}: retried pull uses the same cursor`,
        );
      }
      assert.equal(d.store.getMetadata().firstSyncDone, true);
      assert.equal(d.recomputeCount, 1, `${d.name}: PRs recomputed once`);
    }
    const pullWire = wire.records
      .filter((r) => r.device === "alice-new" && r.path === "/v1/sync/pull")
      .reduce((sum, r) => sum + r.ms, 0);
    record(
      S,
      `${rows} rows, 4 resets mid-page, 256 KiB/s`,
      ms,
      backoffSince(aliceNew, 0),
      `whole first sync; ${pullWire.toFixed(0)}ms of it on the wire`,
    );

    for (const p of [proxyC, proxyD]) p.setLink({});
    proxyA.setLink({});
    // The phone has no live socket here; the app would pull on foreground.
    alicePhone.engine.trigger("foreground");
    await assertAllAgree(S, [aliceNew, alicePhone], [bobNew, bobPhone]);
  });
});
