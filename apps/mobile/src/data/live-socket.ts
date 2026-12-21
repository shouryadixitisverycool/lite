import type { LiveSocket, LiveSocketFactory } from "@lite/core";

// React Native's WebSocket takes headers in a third argument the DOM typings lack (docs/sync/live-and-watch.md).
type RNWebSocketConstructor = new (
  url: string,
  protocols: null,
  options: { headers: Record<string, string> },
) => LiveSocket;

export const createLiveSocket: LiveSocketFactory = ({ url, headers }) => {
  const RNWebSocket = globalThis.WebSocket as unknown as RNWebSocketConstructor;
  return new RNWebSocket(url, null, { headers });
};
