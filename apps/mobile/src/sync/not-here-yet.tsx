import { Linking } from "react-native";
import { useAppStore } from "@/data/app-store";
import { MessagePage } from "@/ui/message-page";
import { Text } from "@/ui/theme";
import type { ConnectionState } from "./connection";
import { connectionText, RELEASES_URL } from "./connection-text";

/** In place of something an alert or a link opened before this phone has synced it, when sync can't bring it now. */
export function NotHereYet({
  what,
  trouble,
  back,
}: {
  /** "workout" or "friend". */
  what: string;
  trouble: ConnectionState;
  back: { label: string; onPress: () => void };
}) {
  const { engine } = useAppStore().sync;
  const { title, detail, button } = connectionText(trouble);
  const press = {
    retry: () => void engine.requestCycle("manual_refresh"),
    update: () => void Linking.openURL(RELEASES_URL).catch(() => {}),
    changes: back.onPress,
  };
  return (
    <MessagePage
      failed
      title={title}
      text={detail}
      button={button?.label ?? back.label}
      haptic={button ? "tap" : "none"}
      onPress={button ? press[button.action] : back.onPress}
    >
      <Text role="small">
        {`This ${what} isn't on this phone yet. lite looks for it again when it syncs.`}
      </Text>
    </MessagePage>
  );
}
