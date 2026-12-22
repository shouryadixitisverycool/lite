import { MAX_DISPLAY_NAME_LENGTH, type WeightUnit } from "@lite/core";
import { useRef, useState } from "react";
import { View } from "react-native";
import { useAppStore } from "@/data/app-store";
import { Detents, Fault, Field } from "@/iron/kit";
import { PLATES } from "@/iron/load";
import { Haptic } from "@/ui/haptic";
import { Text, themedStyles, useColors } from "@/ui/theme";
import { useMounted } from "./hooks";
import { saveProfile } from "./profile";

/** Display name and weight unit. The name saves when you leave the field. Both write a profile patch that syncs to your other devices. */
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
    Haptic.confirm();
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

  const c = useColors();
  const spec = PLATES[unit][unit === "kg" ? 1 : 0] as (typeof PLATES)["kg"][0];
  return (
    <View style={styles.block}>
      <Field
        large
        label="Name"
        accessibilityLabel="Display name"
        value={value}
        invalid={nameError !== null}
        onChangeText={(t) => {
          setDraft(t);
          setNameError(null);
        }}
        onSubmitEditing={() => void saveName()}
        onBlur={() => void saveName()}
        maxLength={MAX_DISPLAY_NAME_LENGTH}
        autoCapitalize="words"
        autoCorrect={false}
        returnKeyType="done"
      />
      {nameError ? <Fault>{nameError}</Fault> : null}
      <View style={styles.unit}>
        <View
          style={[styles.plate, { backgroundColor: spec.color }]}
          importantForAccessibility="no-hide-descendants"
          accessibilityElementsHidden
        >
          <Text style={styles.plateText}>{spec.value}</Text>
          <View style={[styles.hole, { backgroundColor: c.background }]} />
        </View>
        <View style={styles.flex}>
          <Detents
            label="Weight unit"
            value={unit}
            onChange={(u) => void pickUnit(u)}
            options={[
              { value: "kg", label: "kg" },
              { value: "lb", label: "lb" },
            ]}
          />
        </View>
      </View>
      {unitError ? <Fault>{unitError}</Fault> : null}
    </View>
  );
}

const useStyles = themedStyles(() => ({
  flex: { flex: 1 },
  block: { gap: 14 },
  unit: { flexDirection: "row", alignItems: "center", gap: 18 },
  plate: {
    width: 72,
    height: 72,
    borderRadius: 36,
    alignItems: "center",
    paddingTop: 3,
  },
  plateText: { fontSize: 21, fontWeight: "800", color: "#F1EFEA" },
  hole: {
    position: "absolute",
    top: 30,
    width: 12,
    height: 12,
    borderRadius: 6,
  },
}));
