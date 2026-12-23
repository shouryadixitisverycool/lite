import { DatabaseSync } from "node:sqlite";
import {
  createLocalWriter,
  createUuidv7Generator,
  type FetchLike,
  type LiveSocketFactory,
  libraryExerciseId,
  PROTOCOL_VERSION,
  readFriendsOverview,
  SqliteSyncStore,
} from "@lite/core";
import { expect, it } from "vitest";
import { type Session, signUp } from "../account/client";
import { expoSqliteDriver } from "../data/expo-sqlite-driver";
import { fakeExpoDatabase } from "../data/fake-expo-database";
import { startSync } from "./sync-loop";

// Opt-in: runs against a real server. With the verify-lite-server skill, `verify.sh up`, then set
// LITE_E2E_URL=http://127.0.0.1:18080 and two fresh codes from `verify.sh invite`
// in LITE_E2E_INVITE and LITE_E2E_INVITE2.
const url = process.env.LITE_E2E_URL;
const invites = [process.env.LITE_E2E_INVITE, process.env.LITE_E2E_INVITE2];
const newId = createUuidv7Generator();
const exerciseId = libraryExerciseId("Barbell_Squat");

// Node's WebSocket takes headers in its second argument (an undici extension).
const createSocket: LiveSocketFactory = ({ url, headers }) =>
  new WebSocket(url, { headers } as never) as never;

/** A device: its own database and sync loop. `online` false makes every request fail like a dead network. */
async function device(session: Session) {
  const store = await SqliteSyncStore.open(
    expoSqliteDriver(fakeExpoDatabase(new DatabaseSync(":memory:"))),
  );
  const net = { online: true, pushes: 0 };
  const fetch: FetchLike = async (input, init) => {
    if (!net.online) throw new Error("network down");
    if (input.endsWith("/v1/sync/push")) net.pushes++;
    const res = await globalThis.fetch(input, init as RequestInit);
    return { status: res.status, headers: res.headers, text: () => res.text() };
  };
  const sync = startSync({
    session,
    store,
    fetch,
    createSocket,
    generateId: newId,
    onCommentNotPosted: () => {},
  });
  const writer = createLocalWriter({
    ownerId: session.user.id,
    generateId: newId,
  });
  const cycle = () => sync.engine.requestCycle("manual_refresh");
  const friends = () =>
    store.read((db) => readFriendsOverview(db, { nowMs: Date.now() }));
  return { store, sync, writer, net, cycle, friends };
}

async function account(inviteCode: string, username: string) {
  const r = await signUp({
    serverUrl: url as string,
    username,
    password: "made up password 1",
    inviteCode,
    device: { name: "e2e", platform: "android" },
  });
  if (!r.ok) throw new Error(r.message);
  return r.session;
}

async function api(path: string, token: string) {
  const res = await fetch(`${url}${path}`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "X-Lite-Protocol": String(PROTOCOL_VERSION),
    },
  });
  return res.json() as Promise<{ token: string }>;
}

it.skipIf(!url)(
  "two friends see each other's sets, and sets logged offline reach the server once",
  async () => {
    const tag = Date.now().toString(36);
    const sam = await account(invites[0] as string, `sam_${tag}`);
    const ria = await account(invites[1] as string, `ria_${tag}`);
    const { token } = await api("/v1/invites", sam.token);
    await api(`/v1/invites/${token}/accept`, ria.token);

    const phone = await device(sam);
    const other = await device(ria);
    await phone.cycle();

    // Sam logs a workout with one done set. Ria's pull has it.
    const workoutId = newId();
    const entryId = newId();
    const startedAt = new Date().toISOString();
    await phone.store.transaction(async (tx) => {
      await phone.writer.createWorkout(tx, workoutId, {
        title: "Push",
        startedAt,
      });
      await phone.writer.createEntry(tx, entryId, {
        workoutId,
        exerciseId,
        position: 0,
      });
      await phone.writer.createSet(tx, newId(), {
        workoutId,
        entryId,
        position: 0,
        weightG: 60000,
        reps: 5,
        completedAt: startedAt,
      });
    });
    phone.sync.trigger("local_write");
    await phone.cycle();
    await other.cycle();
    const seen = (await other.friends()).friends.find(
      (f) => f.owner.userId === sam.user.id,
    );
    expect(seen?.activity.kind).toBe("training_now");

    // The network drops. Sam logs two more sets, they wait in the outbox, then go out once.
    phone.net.online = false;
    for (const position of [1, 2]) {
      await phone.store.transaction((tx) =>
        phone.writer.createSet(tx, newId(), {
          workoutId,
          entryId,
          position,
          weightG: 60000,
          reps: 5,
          completedAt: new Date().toISOString(),
        }),
      );
      phone.sync.trigger("local_write");
    }
    await phone.cycle();
    expect(phone.sync.engine.getState().status).toBe("backoff");
    const pushesBefore = phone.net.pushes;
    phone.net.online = true;
    phone.sync.setForeground(true);
    await phone.cycle();
    await phone.cycle();
    expect(phone.net.pushes - pushesBefore).toBe(1);
    expect(await phone.store.transaction((tx) => tx.listOutbox(1000))).toEqual(
      [],
    );
    await other.cycle();
    const sets = await other.store.read((db) =>
      db.all<{ n: number }>(
        "SELECT count(*) AS n FROM sets WHERE workout_id = ?",
        [workoutId],
      ),
    );
    expect(sets[0]?.n).toBe(3);

    // Ria logs a finished workout. The live channel nudges Sam's phone, which pulls it.
    const riaWorkout = newId();
    const riaEntry = newId();
    const t = new Date(Date.now() - 3_600_000).toISOString();
    await other.store.transaction(async (tx) => {
      await other.writer.createWorkout(tx, riaWorkout, {
        title: "Legs",
        startedAt: t,
      });
      await other.writer.createEntry(tx, riaEntry, {
        workoutId: riaWorkout,
        exerciseId,
        position: 0,
      });
      await other.writer.createSet(tx, newId(), {
        workoutId: riaWorkout,
        entryId: riaEntry,
        position: 0,
        weightG: 100000,
        reps: 3,
        completedAt: t,
      });
      await other.writer.patchWorkout(tx, riaWorkout, {
        finishedAt: new Date().toISOString(),
      });
    });
    await other.cycle();
    await expect
      .poll(
        async () =>
          (await phone.friends()).friends.find(
            (f) => f.owner.userId === ria.user.id,
          )?.lastWorkout?.workout.id,
        { timeout: 5000 },
      )
      .toBe(riaWorkout);

    phone.sync.stop();
    other.sync.stop();
  },
  30_000,
);
