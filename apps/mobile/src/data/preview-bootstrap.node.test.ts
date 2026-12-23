import { DatabaseSync } from "node:sqlite";
import { createUuidv7Generator, SqliteSyncStore } from "@lite/core";
import { expect, it, vi } from "vitest";
import { signIn } from "../account/client";
import { createFriendInvite, unfriendUser } from "../friends/client";
import { expoSqliteDriver } from "./expo-sqlite-driver";
import { fakeExpoDatabase } from "./fake-expo-database";
import { bootstrapWebPreview, closeNetwork } from "./preview-bootstrap";

async function openLocal() {
  const db = expoSqliteDriver(fakeExpoDatabase(new DatabaseSync(":memory:")));
  const store = await SqliteSyncStore.open(db);
  const newId = createUuidv7Generator({
    getRandomBytes: (n) => crypto.getRandomValues(new Uint8Array(n)),
  });
  return { db, store, newId };
}

it("fills the app once and leaves later changes alone", async () => {
  const local = await openLocal();
  const count = async (table: string) =>
    (await local.db.get<{ n: number }>(`SELECT count(*) n FROM ${table}`))?.n;
  const counts = async () => [
    await count("workouts"),
    await count("sets"),
    await count("routines"),
    await count("routine_folders"),
  ];

  await bootstrapWebPreview(local);
  const first = await counts();
  expect(first[0]).toBeGreaterThan(50);
  expect(first.slice(2)).toEqual([3, 1]);
  const { owners, firstSyncDone } = await local.store.transaction((tx) =>
    tx.getMetadata(),
  );
  expect(owners).toHaveLength(4);
  expect(firstSyncDone).toBe(true);

  await local.db.run("UPDATE profiles SET display_name = 'Sam'");
  const again = await bootstrapWebPreview(local);
  expect(await counts()).toEqual(first);
  expect(
    (await local.db.get<{ n: string }>("SELECT display_name n FROM profiles"))
      ?.n,
  ).toBe("Sam");
  const engine = again?.createSyncLoop().engine;
  await engine?.requestCycle("launch");
  expect(engine?.getState()).toMatchObject({ status: "idle", block: null });
});

it("never sends a request to a server", async () => {
  const real = vi.fn();
  vi.stubGlobal("fetch", real);
  closeNetwork();
  const session = (await bootstrapWebPreview(await openLocal()))?.session;
  if (!session) throw new Error("no session");

  expect((await createFriendInvite({ session })).ok).toBe(true);
  expect(
    await unfriendUser({
      session,
      userId: "00000000-0000-7000-8000-00000000f001",
    }),
  ).toMatchObject({ ok: false, kind: "unreachable" });
  expect(
    await signIn({
      serverUrl: "https://lite.example.com",
      username: "sam",
      password: "correct horse battery",
      device: { name: "Pixel 8", platform: "android" },
    }),
  ).toMatchObject({ ok: false });
  expect(real).not.toHaveBeenCalled();
  vi.unstubAllGlobals();
});
