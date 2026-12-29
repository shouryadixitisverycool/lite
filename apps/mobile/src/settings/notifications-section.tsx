import { View } from "react-native";
import { PUSH_CATEGORIES } from "@/account/client";
import { usePushSettings } from "@/push/hooks";
import { Button } from "@/ui/button";
import { Block, Divider, Note, Section, SwitchRow } from "./components";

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
          <Note text={state.message} />
          <Button label="Try again" kind="secondary" onPress={reload} />
        </Block>
      </Section>
    );
  // Until the server answers, the same rows at the same height, with nothing to
  // switch yet, so the sections below don't move.
  const categories = state.kind === "ready" ? state.categories : null;
  const shown = PUSH_CATEGORIES.filter((c) => !categories || c in categories);
  return (
    <Section title="Notifications" footer="Applies to all your phones.">
      {!state.allowed && (
        <Block>
          <Note text="Notifications are off for lite on this phone." />
          <Button
            label="Turn on"
            kind="primary"
            disabled={!categories}
            accessibilityLabel="Turn on notifications"
            onPress={() => void allow()}
          />
        </Block>
      )}
      {shown.map((c, i) => (
        <View key={c}>
          {(i > 0 || !state.allowed) && <Divider />}
          <SwitchRow
            title={LABELS[c]}
            value={categories && categories[c] === true}
            onValueChange={(on) => void setCategory(c, on)}
          />
        </View>
      ))}
    </Section>
  );
}
