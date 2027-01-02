import { expect, it } from "vitest";
import type { ConnectionId, ConnectionState } from "./connection";
import { connectionText } from "./connection-text";

const say = (id: ConnectionId, more: Partial<ConnectionState> = {}) =>
  connectionText({
    id,
    network: true,
    waiting: 0,
    refused: 0,
    since: 0,
    askedAt: null,
    ...more,
  });

it("says the phone has a connection only when it knows", () => {
  expect(say("silent").detail).toMatch(/^This phone has a connection\. If you/);
  expect(say("silent", { network: null }).detail).toMatch(/^If you use a VPN/);
  expect(say("silent", { network: false }).detail).toMatch(/^If you use a VPN/);
});

it("counts changes", () => {
  expect(say("rejected", { refused: 1 })).toMatchObject({
    title: "Your server refused 1 change",
    detail: "It's still on this phone. Everything else syncs.",
    button: { label: "See the change" },
  });
  expect(say("rejected", { refused: 2 }).title).toBe(
    "Your server refused 2 changes",
  );
  expect(say("waiting", { waiting: 1 }).detail).toBe(
    "It's saved on this phone and on its way to your server.",
  );
  expect(say("waiting", { waiting: 12 }).title).toBe("Sending 12 changes");
});

it("is red only for what needs someone, and offers a button only when pressing helps", () => {
  const ids: ConnectionId[] = [
    "connecting",
    "offline",
    "notfound",
    "silent",
    "error",
    "local",
    "appold",
    "serverold",
    "refused",
    "rejected",
    "waiting",
    "back",
  ];
  const of = (pick: (id: ConnectionId) => boolean) => ids.filter(pick);
  expect(of((id) => say(id).kind === "act")).toEqual([
    "appold",
    "serverold",
    "refused",
    "rejected",
  ]);
  expect(of((id) => say(id).button === null)).toEqual([
    "connecting",
    "offline",
    "serverold",
    "waiting",
    "back",
  ]);
});
