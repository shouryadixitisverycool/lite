import { useRouter } from "expo-router";
import { Linking } from "react-native";
import { useAppStore } from "@/data/app-store";
import { type ConnectionAction, RELEASES_URL } from "./connection-text";

/** What the button in `connectionText` does. */
export function useConnectionAction(): (action: ConnectionAction) => void {
  const router = useRouter();
  const { sync } = useAppStore();
  return (action) => {
    if (action === "retry") void sync.refresh();
    else if (action === "update")
      void Linking.openURL(RELEASES_URL).catch(() => {});
    else router.push("/settings/account");
  };
}
