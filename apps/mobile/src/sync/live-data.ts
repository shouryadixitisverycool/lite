import type { LiveClientStatus, SyncEngineEvent } from "@lite/core";

/**
 * How long a lost connection still counts as live. A reconnect after a dropped
 * socket, a change of network or a quick look at another app takes a few
 * seconds (1, 2, then 4 s of backoff, and a sync), so nothing flickers.
 */
export const LIVE_GRACE_MS = 15_000;

/** Whether friends' rows on this phone are what the server has right now. */
export interface LiveData {
  /**
   * Null when they may be out of date. Otherwise a number that stays the same
   * until that happens, and is a new one once they've caught up again.
   */
  era(): number | null;
  subscribe(listener: () => void): () => void;
}

/** Data that never changes, like the web preview's. */
export const alwaysLive: LiveData = { era: () => 1, subscribe: () => () => {} };

/**
 * Live means the /v1/live socket is open, so the server can say that something
 * changed, and the last sync begun since it opened succeeded. The engine alone can't
 * tell: with nothing to send it sits idle, online or not.
 */
export function trackLiveData() {
  const listeners = new Set<() => void>();
  let connected = false;
  let synced = false;
  /** The running cycle began with the socket open, so nothing slipped in between. */
  let covers = false;
  let eras = 0;
  let era: number | null = null;
  let lostAtMs: number | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;

  // By the clock, not only the timer, which stops while the app is in the background.
  const expired = () => {
    if (lostAtMs === null) return false;
    const goneMs = Date.now() - lostAtMs;
    return goneMs < 0 || goneMs >= LIVE_GRACE_MS;
  };
  const notify = () => {
    for (const listener of listeners) listener();
  };
  const recheck = () => {
    clearTimeout(timer);
    if (!expired()) {
      // The timer stood still in the background, so it waits for what's left by the clock.
      if (lostAtMs !== null)
        timer = setTimeout(recheck, lostAtMs + LIVE_GRACE_MS - Date.now());
      return;
    }
    era = null;
    lostAtMs = null;
    notify();
  };
  const update = () => {
    recheck();
    if (connected && synced) {
      clearTimeout(timer);
      lostAtMs = null;
      if (era !== null) return;
      era = ++eras;
      notify();
    } else if (era !== null && lostAtMs === null) {
      lostAtMs = Date.now();
      timer = setTimeout(recheck, LIVE_GRACE_MS);
    }
  };

  const data: LiveData = {
    era: () => (expired() ? null : era),
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
  return {
    data,
    onSocketStatus(status: LiveClientStatus) {
      connected = status === "connected";
      // What changed while it was closed takes a sync to find out.
      if (!connected) synced = covers = false;
      update();
    },
    onSyncEvent(e: SyncEngineEvent) {
      if (e.type === "cycle_started") covers = connected;
      else if (e.type === "cycle_succeeded") synced ||= covers;
      else if (e.type === "cycle_backoff" || e.type === "blocked")
        synced = false;
      else return;
      update();
    },
    /** Call when the app comes back to the front. */
    recheck,
    stop: () => clearTimeout(timer),
  };
}
