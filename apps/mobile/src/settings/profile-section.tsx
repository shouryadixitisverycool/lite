import { MAX_DISPLAY_NAME_LENGTH, type WeightUnit } from "@lite/core";
import { useRef, useState } from "react";
import { TextInput, View } from "react-native";
import { useAppStore } from "@/data/app-store";
import { Button } from "@/ui/button";
import { Chip } from "@/ui/chip";
import { fonts, Text, themedStyles, useColors } from "@/ui/theme";
import { Block, Divider, Section } from "./components";
import { useMounted } from "./hooks";
import { saveProfile } from "./profile";

/** Display name and weight unit. Both write a profile patch that syncs to your other devices. */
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
  const c = useColors();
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

  const pickUnit = async (next: WeightUnit) => {
    if (next === unit) return;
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
    <Section title="Profile">
      <Block>
        <Text style={styles.label}>Name your friends see</Text>
        <TextInput
          style={styles.input}
          placeholderTextColor={c.muted}
          selectionColor={c.selection}
          cursorColor={c.primary}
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
          accessibilityLabel="Display name"
        />
        {nameError ? (
          <Text style={styles.error} accessibilityRole="alert">
            {nameError}
          </Text>
        ) : null}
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
          <Text style={styles.saved} accessibilityLiveRegion="polite">
            Saved. Friends see it after the next sync.
          </Text>
        ) : null}
      </Block>
      <Divider />
      <Block>
        <View style={styles.unitRow}>
          <View style={styles.unitText}>
            <Text style={styles.title}>Weights in</Text>
            <Text style={styles.muted}>
              Changes how weights show and how you enter them. Logged sets don't
              change.
            </Text>
          </View>
          <View style={styles.chips} accessibilityLabel="Weight unit">
            {(["kg", "lb"] as const).map((u) => (
              <Chip
                key={u}
                label={u}
                selected={unit === u}
                accessibilityLabel={u === "kg" ? "Kilograms" : "Pounds"}
                onPress={() => void pickUnit(u)}
              />
            ))}
          </View>
        </View>
        {unitError ? (
          <Text style={styles.error} accessibilityRole="alert">
            {unitError}
          </Text>
        ) : null}
      </Block>
    </Section>
  );
}

const useStyles = themedStyles((c) => ({
  label: { fontSize: 13, color: c.muted },
  input: {
    minHeight: 48,
    borderRadius: 8,
    paddingHorizontal: 14,
    fontFamily: fonts.regular,
    fontSize: 16,
    color: c.text,
    backgroundColor: c.background,
  },
  title: { fontSize: 16, fontWeight: "500" },
  muted: { fontSize: 13, color: c.muted },
  error: { fontSize: 14, color: c.error },
  saved: { fontSize: 13, color: c.text },
  actions: { flexDirection: "row", gap: 8, alignItems: "center" },
  unitRow: { flexDirection: "row", alignItems: "center", gap: 12 },
  unitText: { flex: 1, gap: 2 },
  chips: { flexDirection: "row", gap: 6 },
}));
