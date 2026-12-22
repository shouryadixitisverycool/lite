import { readFriendNames } from "@lite/core";
import { useEffect } from "react";
import { AppState } from "react-native";
import type { AppStore } from "@/data/app-store";
import { PushNative } from "./native";

/** Registers this phone for push while signed in, and keeps friends' names ready for alerts. */
export function usePushRegistration(app: AppStore | null) {
  useEffect(() => {
    if (!app || !PushNative.supported) return;
    void app.push.refresh();
    const sub = AppState.addEventListener("change", (s) => {
      if (s === "active") void app.push.refresh();
    });
    let active = true;
    let last = "";
    const saveNames = () =>
      app.store
        .read(readFriendNames)
        .then((names) => {
          const json = JSON.stringify(names);
          // A read that ends after signing out must not put the names back.
          if (!active || json === last) return;
          last = json;
          PushNative.setFriends(names);
        })
        .catch(() => {}); // alerts say "A friend" until the next cycle
    void saveNames();
    const unsubscribe = app.sync.engine.subscribe((e) => {
      if (e.type === "cycle_succeeded") void saveNames();
    });
    return () => {
      active = false;
      sub.remove();
      unsubscribe();
    };
  }, [app]);
}
