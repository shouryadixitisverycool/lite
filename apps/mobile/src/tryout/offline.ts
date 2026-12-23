// This build is for looking at the design. It never goes online: it also has no
// INTERNET permission, and Android would crash a request made without one.
const offline = () => Promise.reject(new TypeError("Network request failed"));
const define = (name: string, value: unknown) =>
  Object.defineProperty(globalThis, name, {
    value,
    configurable: true,
    writable: true,
  });

define("fetch", offline);
define(
  "WebSocket",
  class {
    constructor() {
      throw new Error("offline");
    }
  },
);
