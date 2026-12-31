import { MAX_DISPLAY_NAME_LENGTH } from "@lite/core";
import { useRef, useState } from "react";
import { type LayoutRectangle, View } from "react-native";
import { useAppStore } from "@/data/app-store";
import { Button } from "@/ui/button";
import { TextField } from "@/ui/text-field";
import { Text, themedStyles } from "@/ui/theme";
import { notify } from "./confirm";
import { useMounted } from "./hooks";
import { Card, Field, useKeepInView } from "./page";
import { saveProfile } from "./profile";

/** Your display name, a profile patch that syncs to your other devices. */
export function ProfileSection({
  savedName,
  onSaved,
}: {
  /** The name in the local profile row, or null before there is one. */
  savedName: string | null;
  /** Re-reads the profile, so `savedName` shows the write. */
  onSaved: () => Promise<void>;
}) {
  const styles = useStyles();
  const app = useAppStore();
  const mounted = useMounted();
  const saved = savedName ?? app.session.user.username;
  // null while the field shows the saved name.
  const [draft, setDraft] = useState<string | null>(null);
  const [nameBusy, setNameBusy] = useState(false);
  const [nameError, setNameError] = useState<string | null>(null);
  const [justSaved, setJustSaved] = useState(false);
  // While you type, Save stays over the keyboard too.
  const keep = useKeepInView();
  const card = useRef<LayoutRectangle | null>(null);
  const typing = useRef(false);

  const value = draft ?? saved;
  const changed = draft !== null && draft.trim() !== saved;

  const saveName = async () => {
    if (!changed || nameBusy) return;
    setNameBusy(true);
    setNameError(null);
    const submitted = value;
    const r = await saveProfile(app, { displayName: submitted });
    if (!mounted.current) {
      if (!r.ok) notify("Couldn't save your name", "Try again.");
      return;
    }
    if (!r.ok) {
      setNameBusy(false);
      return setNameError(r.message);
    }
    // Re-read first, so the field doesn't show the old name for a frame.
    await onSaved();
    if (!mounted.current) return;
    setNameBusy(false);
    // Text typed while it saved stays as the new draft.
    setDraft((d) => (d === submitted ? null : d));
    setJustSaved(true);
  };

  return (
    <Card
      testID="name-card"
      onLayout={(e) => {
        card.current = e.nativeEvent.layout;
        if (typing.current) keep(card.current);
      }}
    >
      <Field name="Name your friends see" error={nameError}>
        <TextField
          value={value}
          onChangeText={(t) => {
            setDraft(t);
            setJustSaved(false);
            setNameError(null);
          }}
          onFocus={() => {
            typing.current = true;
            keep(card.current);
          }}
          onBlur={() => {
            typing.current = false;
            keep(null);
          }}
          onSubmitEditing={() => void saveName()}
          maxLength={MAX_DISPLAY_NAME_LENGTH}
          autoCapitalize="words"
          autoCorrect={false}
          returnKeyType="done"
          invalid={nameError !== null}
          accessibilityLabel="Display name"
        />
      </Field>
      {changed || nameBusy ? (
        <View style={styles.actions}>
          <Button
            label="Save name"
            kind="primary"
            busy={nameBusy}
            onPress={() => void saveName()}
          />
          <Button
            label="Cancel"
            kind="plain"
            disabled={nameBusy}
            onPress={() => {
              setDraft(null);
              setNameError(null);
            }}
          />
        </View>
      ) : justSaved ? (
        <Text role="small" accessibilityLiveRegion="polite">
          Saved. Friends see it after the next sync.
        </Text>
      ) : null}
    </Card>
  );
}

const useStyles = themedStyles(() => ({
  actions: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
}));
