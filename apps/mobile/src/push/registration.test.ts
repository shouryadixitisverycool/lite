import { describe, expect, it } from "vitest";
import type { AccountApiResult, PushSettings } from "@/account/client";
import { createPushRegistration } from "./registration";

const CONFIG = {
  projectId: "lite-demo",
  appId: "1:1:android:a",
  apiKey: "key",
  senderId: "1",
};
type SettingsReply = AccountApiResult<{ settings: PushSettings }>;
const on: SettingsReply = {
  ok: true,
  settings: { enabled: true, firebase: CONFIG, categories: {} },
};
const down = { ok: false, kind: "unreachable", message: "" } as const;

function setup() {
  const world = {
    supported: true,
    allowed: true,
    token: "token-1" as string | Error,
    /** Runs while native.register is under way. */
    during: () => {},
    settings: on as SettingsReply,
    send: { ok: true } as AccountApiResult,
    now: 0,
    log: [] as string[],
  };
  const reg = createPushRegistration({
    native: {
      get supported() {
        return world.supported;
      },
      isAllowed: () => world.allowed,
      register: async (config, deviceId) => {
        world.log.push(`register ${config.projectId} ${deviceId}`);
        world.during();
        await Promise.resolve();
        if (world.token instanceof Error) throw world.token;
        return world.token;
      },
      unregister: async (deviceId) => {
        world.log.push(`unregister ${deviceId}`);
      },
      setFriends: (names) => {
        world.log.push(`names ${JSON.stringify(names)}`);
      },
    },
    deviceId: "dev",
    getSettings: async () => {
      world.log.push("settings");
      return world.settings;
    },
    sendToken: async (token) => {
      world.log.push(`send ${token}`);
      return world.send;
    },
    now: () => world.now,
  });
  const took = async (force?: boolean) => {
    world.log = [];
    await reg.refresh(force);
    return world.log;
  };
  return { world, reg, took };
}

const FULL = ["settings", "register lite-demo dev", "send token-1"];
const HOUR = 60 * 60 * 1000;

describe("push registration", () => {
  it("registers once, then checks hourly or when forced", async () => {
    const { world, took } = setup();
    expect(await took()).toEqual(FULL);
    expect(await took()).toEqual([]);
    expect(await took(true)).toEqual(FULL);
    world.now = HOUR;
    expect(await took()).toEqual(FULL);
  });

  it("follows the server to another Firebase project", async () => {
    const { world, took } = setup();
    await took();
    world.now = HOUR;
    world.token = "token-2";
    world.settings = {
      ok: true,
      settings: {
        enabled: true,
        firebase: { ...CONFIG, projectId: "lite-new" },
        categories: {},
      },
    };
    expect(await took()).toEqual([
      "settings",
      "register lite-new dev",
      "send token-2",
    ]);
  });

  it("asks nobody for anything without the permission or the module", async () => {
    const { world, took } = setup();
    world.supported = false;
    expect(await took(true)).toEqual([]);
    world.supported = true;
    world.allowed = false;
    expect(await took(true)).toEqual(["unregister dev"]);
    expect(await took(true)).toEqual([]);
  });

  it("drops the token when the permission is taken away, and gets one when it's back", async () => {
    const { world, took } = setup();
    await took();
    world.allowed = false;
    expect(await took()).toEqual(["unregister dev"]);
    world.allowed = true;
    expect(await took()).toEqual(FULL);
    world.allowed = false;
    expect(await took()).toEqual(["unregister dev"]);
  });

  it("stays away from Google when the server has no push", async () => {
    const { world, took } = setup();
    world.settings = { ok: false, kind: "not_found", message: "" };
    expect(await took()).toEqual(["settings"]);
    expect(await took()).toEqual([]);
    world.now = HOUR;
    world.settings = {
      ok: true,
      settings: { enabled: false, firebase: null, categories: {} },
    };
    expect(await took()).toEqual(["settings"]);
  });

  it("tries again on the next foreground after any failure", async () => {
    const { world, took } = setup();
    world.settings = down;
    expect(await took()).toEqual(["settings"]);
    world.settings = on;
    world.token = new Error("offline");
    expect(await took()).toEqual(["settings", "register lite-demo dev"]);
    world.token = "token-1";
    world.send = down;
    expect(await took()).toEqual(FULL);
    world.send = { ok: true };
    expect(await took()).toEqual(FULL);
    expect(await took()).toEqual([]);
  });

  it("runs one check at a time", async () => {
    const { world, reg } = setup();
    await Promise.all([reg.refresh(), reg.refresh()]);
    expect(world.log).toEqual(FULL);
  });

  it("drops a token whose permission went away while it registered", async () => {
    const { world, reg, took } = setup();
    let dropped: Promise<void> | undefined;
    world.during = () => {
      world.allowed = false;
      dropped = reg.refresh();
    };
    await took();
    await dropped;
    expect(world.log).toEqual([
      "settings",
      "register lite-demo dev",
      "unregister dev",
    ]);
    world.during = () => {};
    world.allowed = true;
    expect(await took()).toEqual(FULL);
  });

  it("clears the session again after signing out mid-registration", async () => {
    const { world, reg } = setup();
    let out: Promise<void> | undefined;
    world.during = () => {
      out = reg.signOut();
    };
    await reg.refresh();
    await out;
    expect(world.log.filter((l) => l !== "names {}")).toEqual([
      "settings",
      "register lite-demo dev",
      "unregister dev",
      "unregister dev",
    ]);
  });

  it("sends nothing after signing out, even mid-check", async () => {
    const { world, reg, took } = setup();
    const running = reg.refresh();
    await Promise.resolve(); // the check starts
    await reg.signOut();
    await running;
    expect(world.log).toEqual(["settings", "names {}", "unregister dev"]);
    expect(await took(true)).toEqual([]);
  });
});
