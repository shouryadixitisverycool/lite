import { MessagePage } from "@/ui/message-page";
import { Text } from "@/ui/theme";
import type { ConnectionState } from "./connection";
import { connectionText } from "./connection-text";
import { useConnectionAction } from "./use-connection-action";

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
  const act = useConnectionAction();
  const { title, detail, button } = connectionText(trouble);
  return (
    <MessagePage
      failed
      title={title}
      text={detail}
      button={button?.label ?? back.label}
      haptic={button ? "tap" : "none"}
      onPress={button ? () => act(button.action) : back.onPress}
    >
      <Text role="small">
        {`This ${what} isn't on this phone yet. lite looks for it again when it syncs.`}
      </Text>
    </MessagePage>
  );
}
