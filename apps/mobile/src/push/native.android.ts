import { requireOptionalNativeModule } from "expo";
import { PermissionsAndroid, Platform } from "react-native";
import type { FirebaseClientConfig } from "@/account/client";

// The local module in modules/push-notifications. Optional, so Expo Go and an unbuilt module just have no push.
const native = requireOptionalNativeModule<{
  isAllowed(): boolean;
  register(
    projectId: string,
    appId: string,
    apiKey: string,
    senderId: string,
    deviceId: string,
  ): Promise<string>;
  unregister(deviceId: string): Promise<void>;
  unregisterSaved(): Promise<void>;
  setFriends(json: string): void;
  clearListed(): void;
  setListVisible(visible: boolean): void;
  setVisibleWorkout(id: string): void;
  openSettings(): void;
}>("PushNotifications");

export const PushNative = {
  supported: native !== null,
  isAllowed: () => native?.isAllowed() ?? false,
  async ask() {
    if (!native) return false;
    if (native.isAllowed()) return true;
    if (typeof Platform.Version === "number" && Platform.Version >= 33) {
      const answer = await PermissionsAndroid.request(
        PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS,
      ).catch(() => null);
      if (answer === PermissionsAndroid.RESULTS.DENIED) return false;
    }
    // Granted but turned off in settings, or Android won't show the dialog again.
    if (!native.isAllowed()) native.openSettings();
    return native.isAllowed();
  },
  register: (c: FirebaseClientConfig, deviceId: string) =>
    native
      ? native.register(c.projectId, c.appId, c.apiKey, c.senderId, deviceId)
      : Promise.reject(new Error("no push module in this build")),
  unregister: async (deviceId: string) => {
    await native?.unregister(deviceId).catch(() => {});
  },
  forgetSaved: async () => {
    native?.setFriends("{}");
    await native?.unregisterSaved().catch(() => {});
  },
  setFriends: (names: Record<string, string>) =>
    native?.setFriends(JSON.stringify(names)),
  clearListed: () => native?.clearListed(),
  setListVisible: (visible: boolean) => native?.setListVisible(visible),
  setVisibleWorkout: (id: string | null) => native?.setVisibleWorkout(id ?? ""),
};
