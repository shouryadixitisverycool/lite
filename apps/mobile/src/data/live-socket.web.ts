import type { LiveSocketFactory } from "@lite/core";

/**
 * Browser WebSocket cannot attach the Bearer Authorization header required by
 * `/v1/live`. Refuse rather than opening an unauthenticated socket that would
 * receive 4401 and sign the user out. Web preview uses the offline sync loop.
 */
export const createLiveSocket: LiveSocketFactory = () => {
  throw new Error(
    "Expo Web preview does not support authenticated /v1/live WebSockets; use ?preview=1 or a native build.",
  );
};
