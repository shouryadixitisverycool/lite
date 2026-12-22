import { MAX_DISPLAY_NAME_LENGTH, type WeightUnit } from "@lite/core";
import { useRef, useState } from "react";
import { StyleSheet, View } from "react-native";
import { useAppStore } from "@/data/app-store";
import { stage } from "@/stage/stage";
import { Haptic } from "@/ui/haptic";
import { Field, Key, Pick, T, Wrong } from "@/ui/kit";
import { useMounted } from "./hooks";
import { saveProfile } from "./profile";

/** Your name, written straight on the floor under you, and the unit you lift in. Both sync. */
export function ProfileSection({
  savedName,
  onSaved,
}: {
  /** The name in the local profile row, or null before there is one. */
  savedName: string | null;
  /** Re-reads the profile, so `savedName` shows the write. */
  onSaved: () => Promise<void>;
}) {
  const app = useAppStore();
  const mounted = useMounted();
  const saved = savedName ?? app.session.user.username;
  // null while the field shows the saved name.
  const [draft, setDraft] = useState<string | null>(null);
  const [nameBusy, setNameBusy] = useState(false);
  const [nameError, setNameError] = useState<string | null>(null);
  const [justSaved, setJustSaved] = useState(false);
  // The unit tapped while its write is in flight, so the chip moves at once.
  const [pendingUnit, setPendingUnit] = useState<WeightUnit | null>(null);
  const [unitError, setUnitError] = useState<string | null>(null);
  const unitTicket = useRef(0);

  const value = draft ?? saved;
  const changed = draft !== null && draft.trim() !== saved;
  const unit = pendingUnit ?? app.weightUnit;

  const saveName = async () => {
    if (!changed || nameBusy) return;
    setNameBusy(true);
    setNameError(null);
    const submitted = value;
    const r = await saveProfile(app, { displayName: submitted });
    if (!mounted.current) return;
    if (!r.ok) {
      setNameBusy(false);
      Haptic.refuse();
      return setNameError(r.message);
    }
    // Re-read first, so the field doesn't show the old name for a frame.
    await onSaved();
    if (!mounted.current) return;
    setNameBusy(false);
    // Text typed while it saved stays as the new draft.
    setDraft((d) => (d === submitted ? null : d));
    setJustSaved(true);
    Haptic.success();
    stage.play(app.ownerId, "cheer", 1.1);
  };

  const pickUnit = async (next: WeightUnit) => {
    if (next === unit) return;
    stage.twirl(app.ownerId, next === "kg" ? -1 : 1);
    const ticket = ++unitTicket.current;
    setPendingUnit(next);
    setUnitError(null);
    const r = await saveProfile(app, { weightUnit: next });
    // Only the latest tap decides what the chips show.
    if (!mounted.current || ticket !== unitTicket.current) return;
    setPendingUnit(null);
    if (!r.ok) return setUnitError(r.message);
    void onSaved();
  };

  return (
    <>
      <Field
        label="Your name"
        accessibilityLabel="Name your friends see"
        value={value}
        onChangeText={(t) => {
          setDraft(t);
          setJustSaved(false);
          setNameError(null);
        }}
        onSubmitEditing={() => void saveName()}
        maxLength={MAX_DISPLAY_NAME_LENGTH}
        autoCapitalize="words"
        autoCorrect={false}
        returnKeyType="done"
        error={nameError}
        style={styles.name}
        right={
          changed || nameBusy ? (
            <View style={styles.keys}>
              <Key
                icon="close"
                label="Keep the old name"
                size={44}
                tone="bare"
                disabled={nameBusy}
                onPress={() => {
                  setDraft(null);
                  setNameError(null);
                }}
              />
              <Key
                icon="check"
                label="Save name"
                size={44}
                tone="solid"
                haptic={null}
                busy={nameBusy}
                onPress={() => void saveName()}
              />
            </View>
          ) : undefined
        }
      />
      {justSaved && !changed && (
        <T as="small" tone="soft" accessibilityLiveRegion="polite">
          Saved. Friends see it after the next sync.
        </T>
      )}
      <Pick
        label="Weight unit. Logged sets don't change."
        value={unit}
        onChange={(u) => void pickUnit(u)}
        options={[
          { value: "kg", label: "kg", spoken: "Kilograms" },
          { value: "lb", label: "lb", spoken: "Pounds" },
        ]}
      />
      {unitError && <Wrong>{unitError}</Wrong>}
    </>
  );
}

const styles = StyleSheet.create({
  name: { fontFamily: "AnybodyWide", fontSize: 24, letterSpacing: -0.5 },
  keys: { flexDirection: "row", gap: 4 },
});
