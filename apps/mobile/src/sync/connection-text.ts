import { plural } from "../settings/logic";
import type { ConnectionState } from "./connection";

/** Where the newest lite is, for "Get the update". */
export const RELEASES_URL =
  "https://github.com/shouryadixitisverycool/lite/releases";

/** What pressing the button does: sync again, open RELEASES_URL, or show the refused changes. */
export type ConnectionAction = "retry" | "update" | "changes";

export interface ConnectionText {
  /** `wait` fixes itself. `act` needs someone to do something, and only that is red. `good` goes away by itself. */
  kind: "wait" | "act" | "good";
  title: string;
  detail: string;
  /** Only when pressing it helps. */
  button: { label: string; action: ConnectionAction } | null;
}

const TRY_AGAIN = { label: "Try again", action: "retry" } as const;

/** The same words on every screen. They name a cause only when the app knows it. A VPN is a hint. */
export function connectionText(state: ConnectionState): ConnectionText {
  switch (state.id) {
    case "connecting":
      return {
        kind: "wait",
        title: "Connecting",
        detail: "Your server hasn't answered yet.",
        button: null,
      };
    case "offline":
      return {
        kind: "wait",
        title: "You're offline",
        detail:
          "This phone has no connection. lite syncs by itself when it's back.",
        button: null,
      };
    case "notfound":
      return {
        kind: "wait",
        title: "Can't find your server",
        detail:
          "Its address doesn't lead anywhere right now. If you use a VPN to reach it, check that it's on.",
        button: TRY_AGAIN,
      };
    case "silent":
      return {
        kind: "wait",
        title: "Your server isn't answering",
        detail: `${state.network ? "This phone has a connection. " : ""}If you use a VPN to reach your server, check that it's on.`,
        button: TRY_AGAIN,
      };
    case "error":
      return {
        kind: "wait",
        title: "Your server has a problem",
        detail:
          "An error came back. lite keeps trying. If it goes on, tell whoever runs the server.",
        button: TRY_AGAIN,
      };
    case "local":
      return {
        kind: "wait",
        title: "Sync isn't working",
        detail:
          "Something went wrong on this phone. Your workouts are still here, and lite keeps trying.",
        button: TRY_AGAIN,
      };
    case "appold":
      return {
        kind: "act",
        title: "Update lite to sync",
        detail: "Your server needs a newer version of the app.",
        button: { label: "Get the update", action: "update" },
      };
    case "serverold":
      return {
        kind: "act",
        title: "Your server needs an update",
        detail: "It's older than this app. Ask whoever runs it to update it.",
        button: null,
      };
    case "refused":
      return {
        kind: "act",
        title: "Your server refused to sync",
        detail:
          "Trying again may help. If it doesn't, tell whoever runs the server.",
        button: TRY_AGAIN,
      };
    case "rejected":
      return {
        kind: "act",
        title: `Your server refused ${plural(state.refused, "change")}`,
        detail: `${state.refused === 1 ? "It's" : "They're"} still on this phone. Everything else syncs.`,
        button: {
          label: state.refused === 1 ? "See the change" : "See the changes",
          action: "changes",
        },
      };
    case "waiting":
      return {
        kind: "wait",
        title: `Sending ${plural(state.waiting, "change")}`,
        detail: `${state.waiting === 1 ? "It's" : "They're"} saved on this phone and on ${state.waiting === 1 ? "its" : "their"} way to your server.`,
        button: null,
      };
    case "back":
      return {
        kind: "good",
        title: "Everything is synced",
        detail: "Your server has all your changes.",
        button: null,
      };
  }
}
