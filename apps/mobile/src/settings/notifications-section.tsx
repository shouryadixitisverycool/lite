import { PUSH_CATEGORIES } from "@/account/client";
import { usePushSettings } from "@/push/hooks";
import { Button } from "@/ui/button";
import { Text } from "@/ui/theme";
import { Note, SwitchRow } from "./components";
import { Card, Field, Problem, Rows } from "./page";

/** What a friend does. The screen has "Tell me when a friend" over them. */
const LABELS = {
  friendStarted: "Starts training",
  friendFinished: "Finishes a workout",
  friendPr: "Hits a PR",
  reaction: "Reacts to you",
  comment: "Comments on you",
} as const;

/** On its own a screen reader needs the whole sentence. */
const spoken = (label: string) =>
  `A friend ${label[0]?.toLowerCase()}${label.slice(1)}`;

/** Which alerts your phones get. */
export function NotificationsSection() {
  const { state, reload, allow, setCategory } = usePushSettings();
  if (state.kind === "unavailable")
    return (
      <Card>
        <Note
          text={
            state.reason === "platform"
              ? "Notifications don't work on this phone yet."
              : "This server doesn't send notifications. Whoever runs it can turn them on."
          }
        />
      </Card>
    );
  if (state.kind === "error")
    return (
      <Card>
        <Note text={state.message} />
        <Button label="Try again" kind="secondary" onPress={reload} />
      </Card>
    );
  // Until the server answers, the same rows at the same height, with nothing to
  // switch yet, so what's below doesn't move.
  const categories = state.kind === "ready" ? state.categories : null;
  const shown = PUSH_CATEGORIES.filter((c) => !categories || c in categories);
  return (
    <Card>
      <Field name="Tell me when a friend">
        {!state.allowed && (
          <Problem
            text="Notifications are off on this phone"
            action="Turn on"
            spoken="Turn on notifications"
            disabled={!categories}
            onPress={() => void allow()}
          />
        )}
        <Rows>
          {shown.map((c) => (
            <SwitchRow
              key={c}
              title={LABELS[c]}
              accessibilityLabel={spoken(LABELS[c])}
              value={categories && categories[c] === true}
              onValueChange={(on) => void setCategory(c, on)}
            />
          ))}
        </Rows>
        <Text role="small">Applies to all your phones.</Text>
      </Field>
    </Card>
  );
}
