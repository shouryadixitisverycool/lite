// Latency gate for the live path: one of Eli's friends completes a set on
// their phone and pushes, and we time how long until Eli's synced store has
// that set. This runs on its own server and accounts so the extra sets don't
// disturb the counts that sync.e2e.test.ts asserts on.

import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import {
  libraryExerciseId,
  type SyncEngineEvent,
  type Uuid,
  uuidv7,
} from "../../packages/core/src/index.ts";
import { api, Device, type Session, WireLog, waitFor } from "./client.ts";
import { type Stack, startStack } from "./harness.ts";

const databaseUrl = process.env.LITE_TEST_DATABASE_URL;

const PASSWORD = "correct horse battery staple";
const BENCH = libraryExerciseId("Barbell_Bench_Press_-_Medium_Grip");

const ITERATIONS = Number(process.env.LITE_E2E_LIVE_ITERATIONS ?? 40);
// Loopback budgets for push start -> friend's store has the set. Local runs
// measured p50 16-18 ms and p95 33-43 ms. The p95 budget leaves room for a
// few Postgres or GC stalls on a shared CI runner. The p50 budget moves less
// between runs. Either one fails if a trailing delay like the old 300 ms
// debounce comes back.
const P50_BUDGET_MS = Number(process.env.LITE_E2E_LIVE_P50_BUDGET_MS ?? 50);
const P95_BUDGET_MS = Number(process.env.LITE_E2E_LIVE_P95_BUDGET_MS ?? 120);
// The hub sends the first `changed` per owner at once and throttles
// follow-ups to one per second. A set every few minutes is the real pattern,
// so each sample waits out its owner's window to measure the leading edge.
const SERVER_COALESCE_MS = 1_000;
// Friends take turns pushing. The throttle is per owner, so with four of them
// a round of samples waits out one window instead of four, and 40 samples take
// about 10 s instead of 40 s. The server lets one IP register 5 accounts per
// 10 minutes: Eli plus four friends.
const FRIENDS = ["dana", "fay", "gus", "hal"] as const;
// LiveClient folds a `changed` that lands within 75 ms of the end of its last
// cycle into a trailing follow-up. Each sample starts at least this long after
// the previous one landed, so it measures the leading edge there too.
const CLIENT_GAP_MS = 200;

function percentile(values: number[], p: number): number {
  if (values.length === 0) return Number.NaN;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(
    sorted.length - 1,
    Math.ceil((p / 100) * sorted.length) - 1,
  );
  return sorted[Math.max(0, idx)] ?? Number.NaN;
}

function row(label: string, xs: number[]): string {
  if (xs.length === 0) return `  ${label.padEnd(28)} n=  0`;
  const f = (n: number) => n.toFixed(1).padStart(6);
  return `  ${label.padEnd(28)} n=${String(xs.length).padStart(3)}  p50=${f(percentile(xs, 50))}ms  p95=${f(percentile(xs, 95))}ms  max=${f(Math.max(...xs))}ms`;
}

function iso(offsetMs = 0): string {
  return new Date(Date.now() + offsetMs).toISOString();
}

describe("live latency: push -> friend's store", {
  skip: databaseUrl ? false : "LITE_TEST_DATABASE_URL is not set",
}, () => {
  let stack: Stack;
  const wire = new WireLog();
  const devices: Device[] = [];

  const pushToChanged: number[] = [];
  const pushToStore: number[] = [];
  const friendPull: number[] = [];
  const friendApply: number[] = [];
  const friendPullsPerSample: number[] = [];

  before(async () => {
    stack = await startStack(databaseUrl as string);
  });

  after(async () => {
    for (const d of devices) {
      d.disconnectLive();
      d.engine.stop();
    }
    if (stack) await stack.stop();
    console.log(
      [
        "",
        `Live latency over ${pushToStore.length} samples (loopback, Postgres 18):`,
        row("push start -> changed frame", pushToChanged),
        row("push start -> friend's store", pushToStore),
        row("friend's pull (HTTP)", friendPull),
        row("friend's page apply", friendApply),
      ].join("\n"),
    );
  });

  async function register(
    username: string,
    inviteCode: string,
  ): Promise<Session> {
    const res = await api<Session>(stack.baseUrl, "POST", "/v1/register", {
      body: {
        inviteCode,
        username,
        password: PASSWORD,
        device: { name: `${username} phone`, platform: "android" },
      },
    });
    if (res.status === 429) {
      assert.fail(
        `POST /v1/register rate-limited for ${username} (429): server allows 5 registrations per IP per 10m (eli + ${FRIENDS.length} friends): ${JSON.stringify(res.body)}`,
      );
    }
    assert.equal(res.status, 201, JSON.stringify(res.body));
    return res.body;
  }

  test("a friend's completed set reaches the store within budget", async () => {
    const eli = await register("eli", await stack.adminInvite());
    const eliPhone = new Device(stack.baseUrl, wire, "eli-phone", eli);
    devices.push(eliPhone);

    // Each friend registers with a server invite from Eli, which makes them
    // friends, and starts a workout.
    const friends: Array<{
      phone: Device;
      ownerId: Uuid;
      workoutId: Uuid;
      entryId: Uuid;
      lastChangedAt: number;
    }> = [];
    for (const name of FRIENDS) {
      const invite = await api<{ code: string }>(
        stack.baseUrl,
        "POST",
        "/v1/server-invites",
        { token: eli.token },
      );
      const session = await register(name, invite.body.code);
      const phone = new Device(stack.baseUrl, wire, `${name}-phone`, session);
      devices.push(phone);
      await phone.sync();
      friends.push({
        phone,
        ownerId: session.user.id,
        workoutId: uuidv7(),
        entryId: uuidv7(),
        lastChangedAt: 0,
      });
    }
    await eliPhone.sync();

    eliPhone.connectLive();
    await waitFor("eli hello", () =>
      eliPhone.nudges.find((n) => n.reason === "live_hello"),
    );
    await eliPhone.settle();

    // Each friend starts a workout. Eli's copies of them are the warm-up.
    for (const f of friends) {
      await f.phone.write(async (tx, w) => {
        await w.createWorkout(tx, f.workoutId, {
          title: "Push",
          startedAt: iso(-60_000),
          source: "app",
        });
        await w.createEntry(tx, f.entryId, {
          workoutId: f.workoutId,
          exerciseId: BENCH,
          position: 0,
          restSeconds: 90,
        });
      });
      await f.phone.sync();
    }
    await waitFor("eli has every friend's workout", () =>
      friends.every((f) => eliPhone.store.getWorkout(f.workoutId)),
    );
    await eliPhone.settle();
    // The warm-up pushes started each owner's throttle window.
    const warmedAt = performance.now();
    for (const f of friends) f.lastChangedAt = warmedAt;

    // Resolves the moment a pull page that contains `setId` is applied.
    let watch: {
      workoutId: Uuid;
      setId: Uuid;
      resolve: (atMs: number) => void;
    } | null = null;
    eliPhone.engine.subscribe((event: SyncEngineEvent) => {
      if (event.type !== "pull_progress" || watch === null) return;
      const w0 = watch;
      if (
        eliPhone.store.listSets(w0.workoutId).some((s) => s.id === w0.setId)
      ) {
        const w = watch;
        watch = null;
        w.resolve(performance.now());
      }
    });

    // Counts Eli's pulls for the previous sample. By the time this runs
    // LiveClient's 75 ms window has closed, so a stray client follow-up would
    // already be on the wire. A stray server follow-up for the previous owner
    // would come within that owner's 1 s window, which ends before the owner's
    // next sample, so it lands in some sample's count. Sample windows are
    // contiguous, and the last one waits out a full server window.
    let wireMark = wire.mark();
    const countPulls = () => {
      assert.notEqual(eliPhone.engine.getState().status, "syncing");
      const pulls = wire.since(wireMark, "eli-phone", "/v1/sync/pull");
      wireMark = wire.mark();
      friendPullsPerSample.push(pulls.length);
    };

    let lastAppliedAt = performance.now();
    for (let i = 0; i < ITERATIONS; i += 1) {
      const f = friends[i % friends.length] as (typeof friends)[number];
      const idle =
        Math.max(
          f.lastChangedAt + SERVER_COALESCE_MS + 50,
          lastAppliedAt + CLIENT_GAP_MS,
        ) - performance.now();
      if (idle > 0) await new Promise((r) => setTimeout(r, idle));
      if (i > 0) countPulls();
      else wireMark = wire.mark();

      const setId = uuidv7();
      await f.phone.write((tx, w) =>
        w.createSet(tx, setId, {
          workoutId: f.workoutId,
          entryId: f.entryId,
          position: Math.floor(i / friends.length),
          type: "normal",
          weightG: 80_000,
          reps: 8,
          completedAt: iso(),
          prKinds: [],
        }),
      );

      const frameMark = eliPhone.frames.length;
      const applied = new Promise<number>((resolve) => {
        watch = { workoutId: f.workoutId, setId, resolve };
      });
      const started = performance.now();
      await f.phone.sync();
      let timeout: ReturnType<typeof setTimeout> | undefined;
      const appliedAt = await Promise.race([
        applied,
        new Promise<number>((_, reject) => {
          timeout = setTimeout(
            () => reject(new Error(`sample ${i} timed out`)),
            5_000,
          );
        }),
      ]).finally(() => clearTimeout(timeout));

      const changed = eliPhone.frames
        .slice(frameMark)
        .find(
          (fr) => fr.data.includes('"changed"') && fr.data.includes(f.ownerId),
        );
      assert.ok(changed, `sample ${i}: eli got a changed frame for the owner`);
      f.lastChangedAt = changed.atMs;
      lastAppliedAt = appliedAt;
      pushToChanged.push(changed.atMs - started);
      pushToStore.push(appliedAt - started);

      const pulls = wire.since(wireMark, "eli-phone", "/v1/sync/pull");
      for (const p of pulls) friendPull.push(p.ms);
      const last = pulls[pulls.length - 1];
      if (last) friendApply.push(appliedAt - last.endMs);
    }

    await new Promise((r) => setTimeout(r, SERVER_COALESCE_MS + 50));
    countPulls();

    // One changed frame per sample should cost Eli exactly one pull.
    assert.deepEqual(
      friendPullsPerSample,
      Array.from({ length: ITERATIONS }, () => 1),
      "pulls per sample",
    );

    const slowest = pushToStore
      .map((ms, i) => ({ ms, i }))
      .sort((a, b) => b.ms - a.ms)
      .slice(0, 5)
      .map(({ ms, i }) => `#${i} ${ms.toFixed(1)}ms`)
      .join(", ");
    const p50 = percentile(pushToStore, 50);
    const p95 = percentile(pushToStore, 95);
    assert.ok(
      p50 < P50_BUDGET_MS,
      `push -> friend's store p50 ${p50.toFixed(1)}ms is over the ${P50_BUDGET_MS}ms budget; slowest samples: ${slowest}`,
    );
    assert.ok(
      p95 < P95_BUDGET_MS,
      `push -> friend's store p95 ${p95.toFixed(1)}ms is over the ${P95_BUDGET_MS}ms budget; slowest samples: ${slowest}`,
    );
  });
});
