import type { SyncEngineEvent } from "@lite/core";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { LIVE_GRACE_MS, trackLiveData } from "./live-data";

const synced: SyncEngineEvent = {
  type: "cycle_succeeded",
  pushedOps: 0,
  rejectedOps: 0,
  pulledPages: 1,
  pulledRows: 0,
};
const failed: SyncEngineEvent = {
  type: "cycle_backoff",
  attempt: 0,
  delayMs: 1_000,
  reason: "offline",
  failure: { kind: "unreachable", timedOut: false },
};

let tracker: ReturnType<typeof trackLiveData>;
let changes: (number | null)[];
beforeEach(() => {
  vi.useFakeTimers();
  tracker = trackLiveData();
  changes = [];
  tracker.data.subscribe(() => changes.push(tracker.data.era()));
});
afterEach(() => {
  tracker.stop();
  vi.useRealTimers();
});

const goLive = () => {
  tracker.onSocketStatus("connected");
  tracker.onSyncEvent({ type: "cycle_started" });
  tracker.onSyncEvent(synced);
};

it("is live once the socket is open and a sync has worked since", () => {
  tracker.onSyncEvent({ type: "cycle_started" });
  tracker.onSocketStatus("connected");
  // It began before the socket opened, so something can have changed in between.
  tracker.onSyncEvent(synced);
  expect(tracker.data.era()).toBeNull();
  tracker.onSyncEvent({ type: "cycle_started" });
  tracker.onSyncEvent(synced);
  expect(tracker.data.era()).toBe(1);
});

it("says nothing when the connection is back within the grace time", () => {
  goLive();
  tracker.onSocketStatus("reconnecting");
  vi.advanceTimersByTime(LIVE_GRACE_MS - 1);
  goLive();
  vi.advanceTimersByTime(LIVE_GRACE_MS * 2);
  expect(changes).toEqual([1]);
});

it("counts the grace time from the first loss, however often it retries", () => {
  goLive();
  tracker.onSocketStatus("reconnecting");
  for (let ms = 0; ms < LIVE_GRACE_MS; ms += 5_000) {
    vi.advanceTimersByTime(5_000);
    // The socket opens, but no sync gets through.
    tracker.onSocketStatus("connected");
    tracker.onSyncEvent(failed);
    tracker.onSocketStatus("reconnecting");
  }
  expect(changes).toEqual([1, null]);
});

it("isn't live when syncs fail while the socket stays open", () => {
  goLive();
  tracker.onSyncEvent(failed);
  vi.advanceTimersByTime(LIVE_GRACE_MS);
  expect(tracker.data.era()).toBeNull();
});

it("starts a new era after a loss, so rows from before it don't count", () => {
  goLive();
  tracker.onSocketStatus("reconnecting");
  vi.advanceTimersByTime(LIVE_GRACE_MS);
  goLive();
  expect(changes).toEqual([1, null, 2]);
});

it("goes by the clock when the app was away and no timer ran", () => {
  goLive();
  tracker.onSocketStatus("disconnected");
  vi.setSystemTime(Date.now() + 60 * 60_000);
  expect(tracker.data.era()).toBeNull();
  tracker.recheck();
  expect(changes).toEqual([1, null]);
  goLive();
  expect(tracker.data.era()).toBe(2);
});

it("waits only for what's left of the grace time after a moment away", () => {
  goLive();
  tracker.onSocketStatus("disconnected");
  // The clock moves on, but the timer doesn't.
  vi.setSystemTime(Date.now() + 10_000);
  tracker.recheck();
  vi.advanceTimersByTime(LIVE_GRACE_MS - 10_000 - 1);
  expect(changes).toEqual([1]);
  vi.advanceTimersByTime(1);
  expect(changes).toEqual([1, null]);
});
