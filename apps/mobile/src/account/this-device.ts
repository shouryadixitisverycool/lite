import { Platform } from "react-native";
import type { DeviceInfo } from "./client";

/** What signing in calls this phone, so also its name in the device list. */
export const thisDevice: DeviceInfo = {
  name:
    (Platform.constants as { Model?: string } | undefined)?.Model?.slice(
      0,
      64,
    ) || "Phone",
  platform:
    Platform.OS === "android" || Platform.OS === "ios" ? Platform.OS : "other",
};
