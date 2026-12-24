import { View } from "react-native";
import { PUSH_CATEGORIES } from "@/account/client";
import { usePushSettings } from "@/push/hooks";
import { Button } from "@/ui/button";
import { Block, Divider, Note, Row, Section, Toggle } from "./components";

const LABELS = {
  friendStarted: "A friend starts training",
  friendFinished: "A friend finishes a workout",
  friendPr: "A friend hits a PR",
  reaction: "Someone reacts to your workout",
  comment: "Someone comments on your workout",
} as const;

/** Which alerts your phones get. */
export function NotificationsSection() {
  const { state, reload, allow, setCategory } = usePushSettings();
  if (state.kind === "loading") return null;
  if (state.kind === "unavailable")
    return (
      <Section title="Notifications">
        <Block>
          <Note
            text={
              state.reason === "platform"
                ? "Notifications don't work on this phone yet."
                : "This server doesn't send notifications. Whoever runs it can turn them on."
            }
          />
        </Block>
      </Section>
    );
  if (state.kind === "error")
    return (
      <Section title="Notifications">
        <Block>
          <Note tone="warn" text={state.message} />
          <Button label="Retry" kind="secondary" onPress={reload} />
        </Block>
      </Section>
    );
  const shown = PUSH_CATEGORIES.filter((c) => c in state.categories);
  return (
    <Section title="Notifications" footer="Applies to all your phones.">
      {!state.allowed && (
        <Block>
          <Note
            tone="warn"
            text="Notifications are off for lite on this phone."
          />
          <Button
            label="Turn on"
            kind="primary"
            accessibilityLabel="Turn on notifications"
            onPress={() => void allow()}
          />
        </Block>
      )}
      {shown.map((c, i) => (
        <View key={c}>
          {(i > 0 || !state.allowed) && <Divider />}
          <Row
            title={LABELS[c]}
            right={
              <Toggle
                value={state.categories[c] === true}
                onValueChange={(on) => void setCategory(c, on)}
                accessibilityLabel={LABELS[c]}
              />
            }
          />
        </View>
      ))}
    </Section>
  );
}
