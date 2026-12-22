import type { AccountApiResult, PushSettings } from "@/account/client";
import type { PushNative } from "./native";

/** How often a running app checks that the server still has its token. */
const RECHECK_MS = 60 * 60 * 1000;

export interface PushRegistration {
  /**
   * Makes sure the server can reach this phone. Runs at launch and on every
   * return to the foreground, and only talks to the network when the last good
   * check is over an hour old. `force` skips that.
   */
  refresh(force?: boolean): Promise<void>;
  /** Stops, and forgets this phone's token. For signing out. */
  signOut(): Promise<void>;
}

/**
 * Keeps this phone's push token registered with the server. The server's
 * Firebase config is fetched each time, so a token follows the user to another
 * server and the server to another Firebase project (the native side drops the
 * old token). Failures are quiet: the next return to the foreground tries again.
 */
export function createPushRegistration(options: {
  native: Pick<
    typeof PushNative,
    "supported" | "isAllowed" | "register" | "unregister" | "setFriends"
  >;
  deviceId: string;
  getSettings(): Promise<AccountApiResult<{ settings: PushSettings }>>;
  sendToken(token: string): Promise<AccountApiResult>;
  now?: () => number;
}): PushRegistration {
  const { native, deviceId, getSettings, sendToken } = options;
  const now = options.now ?? Date.now;
  let checkedAt: number | null = null;
  let stopped = false;
  let dropped = false;
  let registering = false;
  // One task at a time, so a removal can't overtake a registration or the reverse.
  let queue: Promise<void> = Promise.resolve();
  const enqueue = (task: () => Promise<void>) => {
    queue = queue.then(task).catch(() => {});
    return queue;
  };

  const check = async () => {
    const r = await getSettings();
    if (stopped) return;
    if (!r.ok) {
      // A server from before push. It may update, but not every minute.
      if (r.kind === "not_found") checkedAt = now();
      return;
    }
    if (r.settings.firebase) {
      registering = true;
      const token = await native
        .register(r.settings.firebase, deviceId)
        .finally(() => {
          registering = false;
        });
      if (stopped || !native.isAllowed()) return;
      if (!(await sendToken(token)).ok) return;
    }
    checkedAt = now();
  };

  return {
    refresh: (force = false) =>
      enqueue(async () => {
        if (stopped || !native.supported) return;
        if (!native.isAllowed()) {
          // No permission, no token. Also when it was taken away later.
          checkedAt = null;
          if (dropped) return;
          dropped = true;
          return native.unregister(deviceId);
        }
        if (!force && checkedAt !== null && now() - checkedAt < RECHECK_MS)
          return;
        dropped = false;
        checkedAt = null;
        await check();
      }),
    async signOut() {
      stopped = true;
      native.setFriends({});
      const late = registering;
      // At once, so alerts stop even if a registration is stuck on the network.
      await native.unregister(deviceId);
      if (!late) return;
      // That registration may have written the session back.
      await queue;
      await native.unregister(deviceId);
    },
  };
}
