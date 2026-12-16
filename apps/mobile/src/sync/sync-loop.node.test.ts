import { DatabaseSync } from "node:sqlite";
import {
  type FetchLike,
  type LiveSocket,
  SqliteSyncStore,
  type Uuid,
} from "@lite/core";
import { expect, it } from "vitest";
import { expoSqliteDriver } from "../data/expo-sqlite-driver";
import { fakeExpoDatabase } from "../data/fake-expo-database";
import { startSync } from "./sync-loop";

const ME: Uuid = "0193c8a1-0000-7000-8000-000000000001";
const flush = () => new Promise((r) => setTimeout(r, 0));

async function setup() {
  const store = await SqliteSyncStore.open(
    expoSqliteDriver(fakeExpoDatabase(new DatabaseSync(":memory:"))),
  );
  const requests: string[] = [];
  // Every request fails as if offline, so cycles end in backoff without a server.
  const fetch: FetchLike = async (url) => {
    requests.push(new URL(url).pathname);
    throw new Error("offline");
  };
  const sockets: (LiveSocket & { closed: boolean; url: string })[] = [];
  const sync = startSync({
    session: {
      serverUrl: "http://lite.test",
      user: { id: ME, username: "me", createdAt: "2026-12-16T00:00:00Z" },
      deviceId: "0193c8a1-0000-7000-8000-0000000000d1",
      token: "tok",
    },
    store,
    fetch,
    createSocket: ({ url }) => {
      const s = {
        url,
        closed: false,
        onopen: null,
        onmessage: null,
        onclose: null,
        onerror: null,
        close() {
          s.closed = true;
        },
      };
      sockets.push(s);
      return s;
    },
  });
  await flush();
  return { sync, requests, sockets };
}

it("runs a cycle and opens /v1/live on start", async () => {
  const { sync, requests, sockets } = await setup();
  expect(requests.length).toBeGreaterThan(0);
  expect(sockets.map((s) => s.url)).toEqual(["ws://lite.test/v1/live"]);
  sync.stop();
});

it("closes the socket in the background and reopens it, with a cycle, in the foreground", async () => {
  const { sync, requests, sockets } = await setup();
  sync.setForeground(false);
  expect(sockets[0]?.closed).toBe(true);

  const before = requests.length;
  sync.setForeground(true);
  await flush();
  expect(sockets).toHaveLength(2);
  expect(requests.length).toBeGreaterThan(before);
  sync.stop();
});

it("stop closes the socket and sends nothing after", async () => {
  const { sync, requests, sockets } = await setup();
  sync.stop();
  expect(sockets[0]?.closed).toBe(true);
  const before = requests.length;
  sync.trigger("local_write");
  sync.setForeground(true);
  await flush();
  expect(requests.length).toBe(before);
  expect(sockets).toHaveLength(1);
});

it("a 4401 close from /v1/live blocks sync until sign-in", async () => {
  const { sync, sockets } = await setup();
  sockets[0]?.onclose?.({ code: 4401 });
  expect(sync.engine.getState().block).toEqual({ kind: "unauthorized" });
  sync.stop();
});
