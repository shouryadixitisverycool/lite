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
  let running: Promise<void> | null = null;
  let stopped = false;
  let dropped = false;

  const run = async () => {
    dropped = false;
    const r = await getSettings();
    if (stopped) return;
    if (!r.ok) {
      // A server from before push. It may update, but not every minute.
      if (r.kind === "not_found") checkedAt = now();
      return;
    }
    if (r.settings.firebase) {
      const token = await native.register(r.settings.firebase, deviceId);
      if (stopped || !(await sendToken(token)).ok) return;
    }
    checkedAt = now();
  };

  return {
    refresh(force = false) {
      if (stopped || !native.supported) return Promise.resolve();
      if (!native.isAllowed()) {
        // No permission, no token. Also when it was taken away later.
        checkedAt = null;
        if (dropped) return Promise.resolve();
        dropped = true;
        return native.unregister(deviceId);
      }
      if (!force && checkedAt !== null && now() - checkedAt < RECHECK_MS)
        return Promise.resolve();
      running ??= run()
        .catch(() => {})
        .finally(() => {
          running = null;
        });
      return running;
    },
    async signOut() {
      stopped = true;
      native.setFriends({});
      await native.unregister(deviceId);
    },
  };
}
