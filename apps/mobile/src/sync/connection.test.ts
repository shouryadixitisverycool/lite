import type { SyncBlockState, SyncFailure } from "@lite/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type ConnectionId, trackConnection } from "./connection";

const UNREACHABLE: SyncFailure = { kind: "unreachable", timedOut: false };
const ERROR: SyncFailure = { kind: "server_error", status: 502 };
const REFUSED: SyncBlockState = {
  kind: "client_error",
  status: 403,
  code: null,
  message: "no",
};

let tracker: ReturnType<typeof trackConnection>;
let probe: ReturnType<typeof vi.fn<() => void>>;
let found: boolean | null;
/** Everything that showed, in order. Null is nothing. */
let seen: (ConnectionId | null)[];

beforeEach(() => {
  vi.useFakeTimers({ now: new Date("2027-01-02T12:00:00Z") });
  found = null;
  probe = vi.fn<() => void>();
  tracker = trackConnection({ probe, lookUp: async () => found });
  seen = [];
  let last: ConnectionId | null = null;
  tracker.connection.subscribe(() => {
    if (now() !== last) seen.push(now());
    last = now();
  });
  tracker.onNetwork(true);
  tracker.start();
});
afterEach(() => {
  tracker.stop();
  vi.useRealTimers();
});

const now = () => tracker.connection.get()?.id ?? null;
const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const start = () => tracker.onSyncEvent({ type: "cycle_started" });
const page = () =>
  tracker.onSyncEvent({ type: "pull_progress", progress: {} as never });
/** The events of one good sync, in the engine's order. */
const succeed = () => {
  start();
  page();
  finish();
};
const finish = () =>
  tracker.onSyncEvent({
    type: "cycle_succeeded",
    pushedOps: 0,
    rejectedOps: 0,
    pulledPages: 1,
    pulledRows: 0,
  });
const fail = (failure: SyncFailure = UNREACHABLE) => {
  tracker.onSyncEvent({ type: "cycle_started" });
  tracker.onSyncEvent({
    type: "cycle_backoff",
    attempt: 0,
    delayMs: 1_000,
    reason: "x",
    failure,
  });
};
const connect = () => {
  tracker.onSocketStatus("connected");
  succeed();
};
const counts = (waiting: number, refused = 0, held = 0) => ({
  waiting,
  refused,
  held,
});
const drop = () => tracker.onSocketStatus("reconnecting");

describe("a short drop", () => {
  it("shows nothing at launch when the server answers in time", async () => {
    await wait(2_900);
    connect();
    await wait(60_000);
    expect(seen).toEqual([]);
  });

  it("shows nothing when the socket is back within 3 seconds", async () => {
    connect();
    await wait(60_000);
    drop();
    await wait(2_900);
    connect();
    await wait(60_000);
    expect(seen).toEqual([]);
  });

  it("shows nothing while only the live socket can't get through", async () => {
    connect();
    probe.mockImplementation(succeed);
    drop();
    await wait(60_000);
    expect(probe).toHaveBeenCalledTimes(1);
    expect(seen).toEqual([]);
  });

  it("shows nothing when the phone changes network", async () => {
    connect();
    tracker.onNetwork(false);
    await wait(1_900);
    tracker.onNetwork(true);
    await wait(60_000);
    expect(seen).toEqual([]);
  });
});

describe("a server that doesn't answer", () => {
  it("says it's connecting after 3 seconds and what's wrong after 10", async () => {
    connect();
    drop();
    fail();
    await wait(2_999);
    expect(now()).toBeNull();
    await wait(1);
    expect(now()).toBe("connecting");
    await wait(6_999);
    expect(now()).toBe("connecting");
    await wait(1);
    expect(now()).toBe("silent");
    await wait(600_000);
    expect(seen).toEqual(["connecting", "silent"]);
  });

  it("counts from when the failed sync began", async () => {
    connect();
    tracker.onSyncEvent({ type: "cycle_started" });
    await wait(6_000);
    tracker.onSyncEvent({
      type: "cycle_backoff",
      attempt: 0,
      delayMs: 1_000,
      reason: "x",
      failure: { kind: "unreachable", timedOut: true },
    });
    expect(now()).toBe("connecting");
    await wait(4_000);
    expect(now()).toBe("silent");
  });

  it("says nothing about a slow first sync", async () => {
    tracker.onSocketStatus("connected");
    tracker.onSyncEvent({ type: "cycle_started" });
    await wait(55_000);
    expect(seen).toEqual([]);
  });

  it("says nothing about a slow first sync without a live socket, once a page is in", async () => {
    tracker.onSyncEvent({ type: "cycle_started" });
    await wait(2_000);
    tracker.onSyncEvent({
      type: "pull_progress",
      progress: {} as never,
    });
    await wait(55_000);
    expect(seen).toEqual([]);
  });

  it("says the address isn't found only when the lookup says so", async () => {
    found = false;
    fail();
    await wait(10_000);
    expect(now()).toBe("notfound");
    found = true;
    fail();
    await wait(1_000);
    expect(now()).toBe("silent");
  });

  it("drops a lookup that a later sync has overtaken", async () => {
    found = false;
    fail();
    succeed();
    drop();
    fail(ERROR);
    await wait(10_000);
    expect(now()).toBe("error");
  });

  it("blames a Wi-Fi sign-in page on nobody", async () => {
    fail({ kind: "not_lite" });
    await wait(10_000);
    expect(now()).toBe("silent");
  });

  it("says so when the app fails after every page, though the server answers", async () => {
    tracker.onSocketStatus("connected");
    for (let i = 0; i < 11; i++) {
      start();
      page();
      tracker.onSyncEvent({
        type: "cycle_backoff",
        attempt: 0,
        delayMs: 1_000,
        reason: "x",
        failure: { kind: "local", storage: null },
      });
      await wait(1_000);
    }
    expect(now()).toBe("local");
    expect(seen).toEqual(["local"]);
    succeed();
    await wait(1_000);
    expect(now()).toBe("back");
  });

  it("never says it's connecting when only the app fails", async () => {
    connect();
    fail({ kind: "local", storage: null });
    await wait(10_000);
    expect(seen).toEqual(["local"]);
  });

  it("doesn't blame the server when the live socket connects after the app failed", async () => {
    fail({ kind: "local", storage: null });
    await wait(200);
    tracker.onSocketStatus("connected");
    await wait(12_000);
    expect(seen).toEqual(["local"]);
  });

  it("doesn't say offline when the app fails on a server it reached without a network", async () => {
    connect();
    tracker.onNetwork(false);
    start();
    page();
    tracker.onSyncEvent({
      type: "cycle_backoff",
      attempt: 0,
      delayMs: 1_000,
      reason: "x",
      failure: { kind: "local", storage: null },
    });
    await wait(10_000);
    expect(seen).toEqual(["local"]);
  });

  it("says when the phone itself is at fault", async () => {
    tracker.onSocketStatus("connected");
    fail({ kind: "local", storage: null });
    await wait(10_000);
    expect(now()).toBe("local");
  });

  it("says at once that the phone can't save, and keeps saying it", async () => {
    fail({ kind: "local", storage: "full" });
    expect(now()).toBe("full");
    // A server that talks or a new network doesn't make room on the phone.
    tracker.onSocketStatus("connected");
    tracker.onNetwork(false);
    tracker.onNetwork(true);
    expect(now()).toBe("full");
    tracker.setForeground(false);
    await wait(60_000);
    tracker.setForeground(true);
    expect(now()).toBe("full");
    fail({ kind: "local", storage: "broken" });
    expect(now()).toBe("unsaved");
    // Sets may be lost until it saves again, whatever the server wants.
    tracker.onSyncEvent({
      type: "blocked",
      block: { kind: "protocol_too_old" },
    });
    expect(now()).toBe("unsaved");
  });
});

describe("a server that answers with errors", () => {
  it("waits 10 seconds, with only 'connecting' before", async () => {
    connect();
    fail(ERROR);
    await wait(3_000);
    expect(now()).toBe("connecting");
    fail(ERROR);
    await wait(6_999);
    expect(now()).toBe("connecting");
    await wait(1);
    expect(now()).toBe("error");
  });

  it("says nothing when one error is followed by success", async () => {
    connect();
    fail(ERROR);
    await wait(2_000);
    succeed();
    await wait(60_000);
    expect(seen).toEqual([]);
  });

  it("replaces 'isn't answering' as soon as an error comes back", async () => {
    fail();
    await wait(12_000);
    fail(ERROR);
    expect(now()).toBe("error");
    fail();
    expect(now()).toBe("error");
    await wait(1_000);
    expect(now()).toBe("silent");
  });
});

describe("offline", () => {
  it("shows after 2 seconds and never stops the probe", async () => {
    connect();
    tracker.onNetwork(false);
    drop();
    await wait(1_999);
    expect(now()).toBeNull();
    await wait(1);
    expect(now()).toBe("offline");
    expect(probe).toHaveBeenCalledTimes(1);
    fail();
    await wait(600_000);
    expect(seen).toEqual(["offline"]);
  });

  it("hides as soon as a server answers without a network", async () => {
    connect();
    tracker.onNetwork(false);
    await wait(5_000);
    expect(now()).toBe("offline");
    succeed();
    expect(now()).toBe("back");
    await wait(600_000);
    expect(now()).toBeNull();
  });

  it("hides when a server answers with errors without a network", async () => {
    connect();
    tracker.onNetwork(false);
    drop();
    await wait(5_000);
    expect(now()).toBe("offline");
    fail(ERROR);
    expect(now()).toBe("error");
    await wait(60_000);
    fail(ERROR);
    await wait(60_000);
    expect(now()).toBe("error");
  });

  it("comes back when that server stops answering too", async () => {
    connect();
    tracker.onNetwork(false);
    await wait(5_000);
    succeed();
    await wait(5_000);
    drop();
    fail();
    await wait(2_000);
    expect(now()).toBe("offline");
  });

  it("goes straight to 'synced' when the network returns", async () => {
    connect();
    drop();
    tracker.onNetwork(false);
    fail();
    await wait(60_000);
    tracker.onNetwork(true);
    await wait(1_500);
    connect();
    await wait(60_000);
    expect(seen).toEqual(["offline", "back", null]);
  });

  it("starts over when the network is back and the server isn't", async () => {
    connect();
    drop();
    tracker.onNetwork(false);
    fail();
    await wait(60_000);
    tracker.onNetwork(true);
    fail();
    await wait(2_999);
    expect(now()).toBe("offline");
    await wait(1);
    expect(now()).toBe("connecting");
    await wait(7_000);
    expect(now()).toBe("silent");
    expect(seen).toEqual(["offline", "connecting", "silent"]);
  });

  it("never says so when the build can't tell", async () => {
    tracker.onNetwork(null);
    fail();
    await wait(60_000);
    expect(seen).toEqual(["connecting", "silent"]);
    expect(tracker.connection.get()?.network).toBeNull();
  });
});

describe("offline next to other signs", () => {
  it("hides when the live socket still gets something", async () => {
    connect();
    tracker.onNetwork(false);
    await wait(5_000);
    expect(now()).toBe("offline");
    tracker.onAlive();
    expect(now()).toBe("back");
    await wait(60_000);
    expect(now()).toBeNull();
  });

  it("doesn't flash when Android gives the network back after a short trip to another app", async () => {
    connect();
    tracker.setForeground(false);
    await wait(5_000);
    tracker.onNetwork(false);
    await wait(15_000);
    tracker.setForeground(true);
    await wait(50);
    tracker.onNetwork(true);
    connect();
    await wait(60_000);
    expect(seen).toEqual([]);
  });

  it("doesn't blame the server when Wi-Fi comes back while you're in the phone's settings", async () => {
    connect();
    tracker.onNetwork(false);
    drop();
    fail();
    await wait(5_000);
    expect(now()).toBe("offline");
    tracker.setForeground(false);
    await wait(3_000);
    tracker.onNetwork(true);
    await wait(12_000);
    tracker.setForeground(true);
    await wait(1_500);
    connect();
    await wait(60_000);
    expect(seen).toEqual(["offline", "back", null]);
  });

  it("gives a new network its own time when a request still hangs on the old one", async () => {
    connect();
    start();
    await wait(5_000);
    tracker.onNetwork(true);
    await wait(55_000);
    tracker.onSyncEvent({
      type: "cycle_backoff",
      attempt: 0,
      delayMs: 1_000,
      reason: "x",
      failure: { kind: "unreachable", timedOut: true },
    });
    await wait(1_000);
    connect();
    await wait(60_000);
    expect(seen).toEqual([]);
  });

  it("starts over on another network while sync waits to retry", async () => {
    found = false;
    connect();
    drop();
    fail();
    await wait(12_000);
    expect(now()).toBe("notfound");
    tracker.onNetwork(true);
    // The name can lead somewhere on this network, like with a VPN.
    await wait(3_000);
    expect(now()).toBe("connecting");
    await wait(6_900);
    expect(now()).toBe("connecting");
    fail();
    await wait(100);
    expect(now()).toBe("notfound");
  });

  it("stays through a short trip to another app", async () => {
    connect();
    tracker.onNetwork(false);
    await wait(5_000);
    tracker.setForeground(false);
    await wait(5_000);
    tracker.setForeground(true);
    expect(now()).toBe("offline");
    expect(seen).toEqual(["offline"]);
  });
});

it("goes on when someone sets the phone's clock back", async () => {
  fail();
  await wait(12_000);
  vi.setSystemTime(Date.now() - 3_600_000);
  connect();
  expect(now()).toBe("back");
  await wait(2_000);
  expect(now()).toBeNull();
});

describe("recovery", () => {
  it("says everything is synced for 2 seconds, once", async () => {
    fail();
    await wait(20_000);
    connect();
    expect(now()).toBe("back");
    await wait(1_999);
    expect(now()).toBe("back");
    await wait(1);
    expect(now()).toBeNull();
    succeed();
    await wait(60_000);
    expect(seen).toEqual(["connecting", "silent", "back", null]);
  });

  it("keeps what just showed for a second, so it can't blink", async () => {
    await wait(3_000);
    expect(now()).toBe("connecting");
    await wait(200);
    connect();
    expect(now()).toBe("connecting");
    await wait(800);
    expect(now()).toBe("back");
  });

  it("waits with 'synced' until nothing is left to send", async () => {
    tracker.onCounts(counts(3));
    fail();
    await wait(20_000);
    connect();
    await wait(500);
    expect(now()).toBe("silent");
    tracker.onCounts(counts(0));
    expect(now()).toBe("back");
    expect(seen).toEqual(["connecting", "silent", "back"]);
  });

  it("doesn't go blank between the socket and the first sync", async () => {
    fail();
    await wait(20_000);
    tracker.onSocketStatus("connected");
    await wait(700);
    succeed();
    expect(seen).toEqual(["connecting", "silent", "back"]);
  });

  it("stops saying so when the socket is back but the first sync is slow", async () => {
    fail();
    await wait(20_000);
    tracker.onSocketStatus("connected");
    await wait(3_000);
    expect(now()).toBeNull();
  });

  it("drops 'synced' for new trouble", async () => {
    fail();
    await wait(20_000);
    connect();
    await wait(1_000);
    tracker.onSyncEvent({ type: "blocked", block: REFUSED });
    expect(now()).toBe("refused");
  });
});

describe("a good sync that takes a while after its page", () => {
  it.each<[ConnectionId, () => Promise<void>]>([
    [
      "silent",
      async () => {
        fail();
        await wait(20_000);
      },
    ],
    [
      "offline",
      async () => {
        tracker.onNetwork(false);
        await wait(20_000);
      },
    ],
    [
      "waiting",
      async () => {
        tracker.onCounts(counts(1));
        await wait(20_000);
      },
    ],
  ])("goes from %s to 'synced' without a blank", async (id, trouble) => {
    connect();
    await trouble();
    expect(now()).toBe(id);
    start();
    tracker.onSyncEvent({ type: "push_progress" });
    await wait(80);
    page();
    await wait(80);
    finish();
    await wait(80);
    tracker.onCounts(counts(0));
    await wait(5_000);
    expect(seen.slice(seen.indexOf(id))).toEqual([id, "back", null]);
  });

  it("stops saying what was wrong 3 seconds after the first page", async () => {
    fail();
    await wait(20_000);
    start();
    for (let i = 0; i < 10; i++) {
      page();
      await wait(1_000);
    }
    expect(now()).toBeNull();
    finish();
    expect(now()).toBe("back");
  });

  it.each([ERROR, UNREACHABLE])(
    "counts a failure after many pages from the last one: %o",
    async (failure) => {
      start();
      for (let i = 0; i < 20; i++) {
        await wait(1_000);
        page();
      }
      await wait(200);
      tracker.onSyncEvent({
        type: "cycle_backoff",
        attempt: 0,
        delayMs: 1_000,
        reason: "x",
        failure,
      });
      await wait(2_700);
      expect(seen).toEqual([]);
      await wait(100);
      expect(now()).toBe("connecting");
    },
  );
});

describe("what needs a person", () => {
  it.each<[SyncBlockState, ConnectionId | null]>([
    [{ kind: "protocol_too_old" }, "appold"],
    [{ kind: "protocol_too_new" }, "serverold"],
    [REFUSED, "refused"],
    // The app is on its way to Sign in.
    [{ kind: "unauthorized" }, null],
  ])("shows at once: %o", (block, id) => {
    connect();
    tracker.onSyncEvent({ type: "blocked", block });
    expect(now()).toBe(id);
  });

  it("stops asking for an update soon after the server answers", async () => {
    connect();
    tracker.onSyncEvent({
      type: "blocked",
      block: { kind: "protocol_too_old", minProtocolVersion: 3 },
    });
    await wait(5_000);
    tracker.onSyncEvent({ type: "unblocked" });
    start();
    for (let i = 0; i < 4; i++) {
      await wait(1_000);
      page();
    }
    expect(now()).toBeNull();
  });

  it("outranks being offline", async () => {
    connect();
    tracker.onSyncEvent({ type: "blocked", block: REFUSED });
    tracker.onNetwork(false);
    await wait(60_000);
    expect(seen).toEqual(["refused"]);
  });

  it("stays while 'Try again' runs, and until the same refusal comes back", async () => {
    connect();
    tracker.onSyncEvent({ type: "blocked", block: REFUSED });
    await wait(5_000);
    tracker.onSyncEvent({ type: "unblocked" });
    tracker.onSyncEvent({ type: "cycle_started" });
    await wait(4_000);
    tracker.onSyncEvent({ type: "blocked", block: REFUSED });
    await wait(60_000);
    expect(seen).toEqual(["refused"]);
  });

  it("turns into 'synced' when 'Try again' works", async () => {
    connect();
    tracker.onSyncEvent({ type: "blocked", block: REFUSED });
    await wait(5_000);
    tracker.onSyncEvent({ type: "unblocked" });
    succeed();
    expect(seen).toEqual(["refused", "back"]);
  });

  it("counts refused changes, below any trouble with the connection", async () => {
    connect();
    tracker.onCounts(counts(0, 2));
    expect(tracker.connection.get()).toMatchObject({
      id: "rejected",
      refused: 2,
    });
    drop();
    fail();
    await wait(3_000);
    expect(now()).toBe("connecting");
    await wait(1_000);
    connect();
    expect(now()).toBe("rejected");
    tracker.onCounts(counts(0));
    // Still the old number for the second it has to stay.
    expect(tracker.connection.get()).toMatchObject({
      id: "rejected",
      refused: 2,
    });
    await wait(60_000);
    expect(seen).toEqual(["rejected", "connecting", "rejected", null]);
  });

  it.each<[SyncBlockState, ConnectionId]>([
    [{ kind: "protocol_too_old" }, "appold"],
    [{ kind: "protocol_too_new" }, "serverold"],
  ])("goes straight to 'synced' after an update: %o", async (block, id) => {
    connect();
    tracker.onSyncEvent({ type: "blocked", block });
    drop();
    await wait(60_000);
    tracker.onSyncEvent({ type: "unblocked" });
    await wait(500);
    connect();
    expect(seen).toEqual([id, "back"]);
  });
});

describe("changes that wait", () => {
  it("shows after 10 seconds, with the count as it goes down", async () => {
    connect();
    tracker.onCounts(counts(3));
    await wait(9_999);
    expect(now()).toBeNull();
    await wait(1);
    expect(tracker.connection.get()).toMatchObject({
      id: "waiting",
      waiting: 3,
    });
    await wait(2_000);
    tracker.onCounts(counts(1));
    expect(tracker.connection.get()?.waiting).toBe(1);
    tracker.onCounts(counts(0));
    expect(now()).toBe("back");
  });
});

describe("changes held for a server update", () => {
  it("never says everything is synced, then or later", async () => {
    tracker.onCounts(counts(0, 0, 2));
    fail();
    await wait(20_000);
    connect();
    await wait(60_000);
    expect(seen).toEqual(["connecting", "silent", null]);
    tracker.onCounts(counts(0));
    succeed();
    await wait(60_000);
    expect(seen).toEqual(["connecting", "silent", null]);
  });
});

describe("a sync that hangs while the server is there", () => {
  it.each<[string, () => void]>([
    [
      "the socket came back",
      () => {
        drop();
        tracker.onSocketStatus("connected");
      },
    ],
    ["a ping", () => tracker.onAlive()],
  ])("counts from the last sign of it: %s", async (_, sign) => {
    connect();
    start();
    await wait(20_000);
    sign();
    tracker.onSyncEvent({
      type: "cycle_backoff",
      attempt: 0,
      delayMs: 1_000,
      reason: "x",
      failure: { kind: "unreachable", timedOut: true },
    });
    expect(now()).toBeNull();
    await wait(3_000);
    expect(now()).toBe("connecting");
  });
});

describe("while changes are being sent", () => {
  const sending = async () => {
    connect();
    tracker.onCounts(counts(3));
    await wait(15_000);
    expect(now()).toBe("waiting");
  };

  it("doesn't change for a short drop", async () => {
    await sending();
    drop();
    await wait(300);
    tracker.onSocketStatus("connected");
    await wait(20_000);
    expect(seen).toEqual(["waiting"]);
  });

  it("doesn't change for a trip to another app, even when a sync fails there", async () => {
    await sending();
    tracker.setForeground(false);
    drop();
    fail();
    await wait(20_000);
    tracker.setForeground(true);
    await wait(300);
    tracker.onSocketStatus("connected");
    await wait(20_000);
    expect(seen).toEqual(["waiting"]);
  });

  it("doesn't change for one error", async () => {
    await sending();
    fail(ERROR);
    await wait(500);
    succeed();
    tracker.onCounts(counts(0));
    await wait(20_000);
    expect(seen).toEqual(["waiting", "back", null]);
  });

  it("gives way to real trouble after the usual wait", async () => {
    await sending();
    drop();
    fail();
    await wait(2_999);
    expect(now()).toBe("waiting");
    await wait(1);
    expect(now()).toBe("connecting");
    await wait(7_000);
    expect(seen).toEqual(["waiting", "connecting", "silent"]);
  });
});

describe("in the background", () => {
  it("doesn't count a short trip against a server that was just lost", async () => {
    connect();
    drop();
    await wait(1_000);
    tracker.setForeground(false);
    await wait(20_000);
    tracker.setForeground(true);
    await wait(2_000);
    connect();
    await wait(60_000);
    expect(seen).toEqual([]);
  });

  it("doesn't count a short trip for changes that wait", async () => {
    connect();
    tracker.onCounts(counts(1));
    tracker.setForeground(false);
    drop();
    await wait(20_000);
    tracker.setForeground(true);
    // The sync that sends them is still on its way.
    tracker.onSocketStatus("connected");
    await wait(2_000);
    succeed();
    tracker.onCounts(counts(0));
    await wait(60_000);
    expect(seen).toEqual([]);
  });

  it("says nothing new, and looks again when the app is back", async () => {
    connect();
    tracker.setForeground(false);
    drop();
    await wait(600_000);
    expect(seen).toEqual([]);
    tracker.setForeground(true);
    await wait(2_000);
    connect();
    await wait(60_000);
    expect(seen).toEqual([]);
  });

  it("goes on after a quick look at another app", async () => {
    fail();
    await wait(12_000);
    expect(now()).toBe("silent");
    tracker.setForeground(false);
    await wait(5_000);
    tracker.setForeground(true);
    expect(now()).toBe("silent");
    expect(seen).toEqual(["connecting", "silent"]);
  });

  it("starts over after longer", async () => {
    fail();
    await wait(12_000);
    tracker.setForeground(false);
    await wait(60_000);
    tracker.setForeground(true);
    expect(now()).toBeNull();
    await wait(3_000);
    expect(now()).toBe("connecting");
  });
});

describe("a phone that can't save", () => {
  const FULL: SyncFailure = { kind: "local", storage: "full" };

  it("says so the whole time, also while the next sync brings pages", async () => {
    connect();
    for (let i = 0; i < 5; i++) {
      start();
      page();
      await wait(2_000);
      tracker.onSyncEvent({
        type: "cycle_backoff",
        attempt: 0,
        delayMs: 1_000,
        reason: "x",
        failure: FULL,
      });
      await wait(5_000);
    }
    expect(seen).toEqual(["full"]);
    succeed();
    await wait(1_000);
    expect(now()).toBe("back");
  });

  it("still says so when the server can't be reached or fails", async () => {
    connect();
    fail(FULL);
    await wait(2_000);
    for (const failure of [
      undefined,
      { kind: "server_error", status: 502 },
    ] as const) {
      fail(failure);
      await wait(15_000);
    }
    tracker.onNetwork(false);
    await wait(5_000);
    fail({ kind: "local", storage: null });
    await wait(15_000);
    expect(seen).toEqual(["full"]);
    succeed();
    await wait(1_000);
    expect(now()).toBe("back");
  });

  it("still says so after a long trip to another app", async () => {
    connect();
    fail(FULL);
    tracker.setForeground(false);
    await wait(60_000);
    tracker.setForeground(true);
    await wait(20_000);
    expect(seen).toEqual(["full"]);
  });
});

describe("a pull to refresh that fails", () => {
  const shown = () => tracker.connection.get();

  it("says why at once, and not after the usual wait", async () => {
    connect();
    fail();
    tracker.onAsked();
    expect(shown()).toMatchObject({
      id: "silent",
      askedAt: expect.any(Number),
    });
  });

  it("says offline at once without a network", async () => {
    connect();
    tracker.onNetwork(false);
    fail();
    tracker.onAsked();
    expect(shown()).toMatchObject({
      id: "offline",
      askedAt: expect.any(Number),
    });
  });

  it("says at once that the app fails", async () => {
    connect();
    fail({ kind: "local", storage: null });
    tracker.onAsked();
    expect(shown()).toMatchObject({ id: "local", askedAt: expect.any(Number) });
  });

  it("stays the answer when a surer reason comes a moment later", async () => {
    connect();
    fail();
    await wait(4_000);
    expect(shown()).toMatchObject({ id: "connecting", askedAt: null });
    tracker.onAsked();
    const asked = shown()?.askedAt;
    expect(asked).toEqual(expect.any(Number));
    fail({ kind: "server_error", status: 502 });
    await wait(1_500);
    expect(shown()).toMatchObject({ id: "error", askedAt: asked });
    succeed();
    await wait(4_000);
    expect(shown()).toBeNull();
    fail();
    await wait(12_000);
    expect(shown()).toMatchObject({ id: "silent", askedAt: null });
  });

  it("is news again when the reason already shows", async () => {
    connect();
    fail();
    await wait(12_000);
    const before = shown();
    expect(before).toMatchObject({ id: "silent", askedAt: null });
    fail();
    tracker.onAsked();
    expect(shown()).toMatchObject({
      id: "silent",
      askedAt: expect.any(Number),
    });
    expect(shown()?.since).toBeGreaterThan(before?.since ?? 0);
  });
});

it("knows when sync last worked", async () => {
  expect(tracker.connection.syncedAt()).toBeNull();
  connect();
  const at = Date.now();
  await wait(5_000);
  fail();
  expect(tracker.connection.syncedAt()).toBe(at);
});

it("keeps the same object until something changes", async () => {
  fail();
  await wait(12_000);
  const before = tracker.connection.get();
  fail();
  await wait(5_000);
  expect(tracker.connection.get()).toBe(before);
});
