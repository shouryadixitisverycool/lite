// Hevy import against the real lite-server: an imported batch pushes with no
// rejections, another device pulls it whole, re-importing sends nothing, and
// a device that never had a deleted workout drops it silently on re-import.

import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { syntheticHevyFile } from "../../packages/core/src/import/testing.ts";
import {
  type HevyCsvRow,
  type HevyImportOptions,
  importHevyRows,
  libraryExerciseId,
  MAX_PUSH_OPS,
  prepareHevyImport,
  type Uuid,
} from "../../packages/core/src/index.ts";
import { api, Device, type Session, WireLog } from "./client.ts";
import { type Stack, startStack } from "./harness.ts";

const databaseUrl = process.env.LITE_TEST_DATABASE_URL;
const PASSWORD = "correct horse battery staple";
const BENCH = libraryExerciseId("Barbell_Bench_Press_-_Medium_Grip");

/** 30 ordinary workouts, then one with every awkward value the mapping handles. */
function hevyFile(): HevyCsvRow[] {
  const rows = syntheticHevyFile({
    workouts: 30,
    firstDay: new Date(Date.UTC(2024, 0, 1)),
    exercisesPerWorkout: 3,
    setsPerExercise: 3,
  });
  const odd = {
    title: `  Grüße 💪 ${"x".repeat(120)}`,
    start_time: "15 Mar 2024, 18:05",
    end_time: "15 Mar 2024, 17:00",
    description: "nul\u0000byte",
    superset_id: "",
    exercise_notes: " ",
  };
  rows.push(
    {
      ...odd,
      exercise_title: "Bench Press (Barbell)",
      set_index: "0",
      set_type: "dropset",
      weight_kg: "2000",
      reps: "8.0",
      distance_km: "",
      duration_seconds: "",
      rpe: "8.3",
    },
    {
      ...odd,
      exercise_title: "Bench Press (Barbell)",
      set_index: "0",
      set_type: "who-knows",
      weight_kg: "-900",
      reps: "nope",
      distance_km: "",
      duration_seconds: "999999",
      rpe: "12",
    },
    {
      ...odd,
      exercise_title: "",
      superset_id: "5",
      set_index: "0",
      set_type: "normal",
      weight_kg: "",
      reps: "",
      distance_km: "5000",
      duration_seconds: "60",
      rpe: "",
    },
  );
  return rows;
}

describe("Hevy import x lite-server", {
  skip: databaseUrl ? false : "LITE_TEST_DATABASE_URL is not set",
}, () => {
  let stack: Stack;
  const wire = new WireLog();
  const devices: Device[] = [];
  const rows = hevyFile();

  async function login(deviceName: string): Promise<Session> {
    const res = await api<Session>(stack.baseUrl, "POST", "/v1/login", {
      body: {
        username: "importer",
        password: PASSWORD,
        device: { name: deviceName, platform: "android" },
      },
    });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    return res.body;
  }

  function device(name: string, session: Session): Device {
    const d = new Device(stack.baseUrl, wire, name, session);
    devices.push(d);
    return d;
  }

  function options(d: Device): HevyImportOptions {
    return {
      store: d.store,
      userId: d.userId,
      timeZone: "Europe/London",
      mapExercise: (title) =>
        title === "Bench Press (Barbell)" ? BENCH : null,
      computePrKinds: () => [],
      recomputePrKinds: () => [],
    };
  }

  let phone: Device;
  let tablet: Device;

  before(async () => {
    stack = await startStack(databaseUrl as string);
    const code = await stack.adminInvite();
    const res = await api<Session>(stack.baseUrl, "POST", "/v1/register", {
      body: {
        inviteCode: code,
        username: "importer",
        password: PASSWORD,
        device: { name: "Importer Phone", platform: "android" },
      },
    });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    phone = device("importer-phone", res.body);
    tablet = device("importer-tablet", await login("Importer Tablet"));
  });

  after(async () => {
    for (const d of devices) d.engine.stop();
    if (stack) await stack.stop();
  });

  test("an imported batch pushes with no rejections and pulls whole on another device", async () => {
    await phone.sync();
    const result = await importHevyRows(rows, options(phone));
    assert.equal(result.workoutsImported, 31);
    assert.ok(result.opsAppended > 2 * MAX_PUSH_OPS);

    const mark = wire.mark();
    await phone.sync();
    const pushes = wire.since(mark, phone.name, "/v1/sync/push");
    assert.ok(
      pushes.length >= 3,
      `expected several pushes, got ${pushes.length}`,
    );
    for (const p of pushes) {
      const body = p.body as { results: Array<{ status: string }> };
      assert.deepEqual(
        body.results.filter((r) => r.status !== "applied"),
        [],
        "every import op applies",
      );
    }
    assert.deepEqual(phone.store.getOutbox(), []);
    assert.deepEqual(phone.store.getSyncErrors(), []);

    await tablet.sync();
    const mine = (d: Device) =>
      d.store
        .listWorkouts(d.userId)
        .map((w) => ({
          id: w.id,
          title: w.title,
          notes: w.notes,
          startedAt: w.startedAt,
          finishedAt: w.finishedAt,
          source: w.source,
          entries: d.store.listEntries(w.id).map((e) => ({
            id: e.id,
            exerciseId: e.exerciseId,
            supersetGroup: e.supersetGroup,
            sets: d.store
              .listSets(w.id)
              .filter((s) => s.entryId === e.id)
              .map(({ syncError: _s, ownerId: _o, ...s }) => s),
          })),
        }))
        .sort((a, b) => a.id.localeCompare(b.id));
    assert.deepEqual(mine(tablet), mine(phone));
    const odd = tablet.store
      .listWorkouts(tablet.userId)
      .find((w) => w.title.startsWith("Grüße"));
    assert.ok(odd);
    assert.equal(odd.notes, "nulbyte");
    assert.equal(odd.startedAt, "2024-03-15T18:05:00.000Z");
    assert.equal(odd.finishedAt, odd.startedAt);
    assert.equal(
      tablet.store.listCustomExercises(tablet.userId).length,
      phone.store.listCustomExercises(phone.userId).length,
    );
  });

  test("re-importing the same file sends nothing", async () => {
    const again = await importHevyRows(rows, options(phone));
    assert.equal(again.workoutsImported, 0);
    assert.equal(again.opsAppended, 0);
    assert.equal(again.skippedAlreadyImported, 31);
    const mark = wire.mark();
    await phone.sync();
    assert.equal(wire.since(mark, phone.name, "/v1/sync/push").length, 0);
  });

  test("a device that never had a deleted workout drops it silently on re-import", async () => {
    const victim = tablet.store
      .listWorkouts(tablet.userId)
      .find((w) => w.source === "hevy") as { id: Uuid };
    await tablet.store.transaction((tx) =>
      tablet.writer.deleteRow(tx, "workout", victim.id),
    );
    await tablet.sync();

    const fresh = device("importer-new-phone", await login("Importer New"));
    await fresh.sync();
    const prepared = await prepareHevyImport(rows, options(fresh));
    assert.equal(prepared.counts.alreadyImported, 30);
    assert.equal(prepared.counts.toImport, 1);
    await prepared.run();
    assert.ok(fresh.store.getWorkout(victim.id));

    await fresh.sync();
    assert.equal(fresh.store.getWorkout(victim.id), null);
    assert.deepEqual(fresh.store.getMetadata().hevyDeletedSkippedIds, [
      victim.id,
    ]);
    assert.deepEqual(fresh.store.getSyncErrors(), []);
    assert.deepEqual(fresh.store.getOutbox(), []);
    assert.equal(
      fresh.events.some((e) => e.type === "workoutDeletedElsewhere"),
      false,
    );

    const third = await prepareHevyImport(rows, options(fresh));
    assert.equal(third.counts.deletedBefore, 1);
    assert.equal(third.counts.toImport, 0);
  });
});
