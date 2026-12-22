import { MAX_DISPLAY_NAME_LENGTH, type WeightUnit } from "@lite/core";
import { useRouter } from "expo-router";
import { useEffect, useRef, useState } from "react";
import { View } from "react-native";
import { useAppStore } from "@/data/app-store";
import {
  DevicesSection,
  ServerSection,
  SignOutSection,
} from "@/settings/account-sections";
import { useMounted, useSyncDiagnostics } from "@/settings/hooks";
import { plural, serverHost } from "@/settings/logic";
import { seedSettingsPreview } from "@/settings/preview";
import { saveProfile } from "@/settings/profile";
import { SyncSection } from "@/settings/sync-section";
import { Field } from "@/space/field";
import { Key } from "@/space/key";
import { Blank, Fault, Line, Page, Unread } from "@/space/page";
import { Haptic } from "@/ui/haptic";
import { Text, themedStyles } from "@/ui/theme";

/** You: your name and unit, sync, the Hevy import, the server, devices and the way out. */
export default function SettingsScreen() {
  const styles = useStyles();
  const app = useAppStore();
  const router = useRouter();
  const { data: diag, failure, refresh } = useSyncDiagnostics();

  // Dev-only: the web preview has no server, so it pretends the first sync happened.
  useEffect(() => {
    void seedSettingsPreview(app).then((seeded) => {
      if (seeded) void refresh();
    });
  }, [app, refresh]);

  if (!diag)
    return (
      <Page>
        {failure ? (
          <Unread failure={failure} onRetry={() => void refresh()} />
        ) : (
          <Blank busy />
        )}
      </Page>
    );
  return (
    <Page>
      <Profile
        savedName={diag.profile?.displayName ?? null}
        onSaved={refresh}
      />
      <Text style={styles.sub}>
        @{app.session.user.username} {serverHost(app.session.serverUrl)}
      </Text>
      <SyncSection diag={diag} refresh={refresh} />
      <Line
        glyph="import"
        title="Hevy import"
        detail={
          !diag.firstSyncDone
            ? "After the first sync"
            : diag.hevyDeletedSkippedCount > 0
              ? `${plural(diag.hevyDeletedSkippedCount, "workout")} skipped, you deleted them`
              : null
        }
        onPress={() => router.push("/settings/import-hevy")}
      />
      <ServerSection />
      <DevicesSection />
      <SignOutSection pending={diag.pendingOutboxCount} />
    </Page>
  );
}

/** Display name and weight unit. Both write a profile patch that syncs to your other devices. */
function Profile({
  savedName,
  onSaved,
}: {
  /** The name in the local profile row, or null before there is one. */
  savedName: string | null;
  onSaved: () => Promise<void>;
}) {
  const styles = useStyles();
  const app = useAppStore();
  const mounted = useMounted();
  const saved = savedName ?? app.session.user.username;
  // null while the field shows the saved name.
  const [draft, setDraft] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The unit tapped while its write is in flight, so the key moves at once.
  const [pendingUnit, setPendingUnit] = useState<WeightUnit | null>(null);
  const ticket = useRef(0);
  const value = draft ?? saved;
  const changed = draft !== null && draft.trim() !== saved;
  const unit = pendingUnit ?? app.weightUnit;

  const saveName = async () => {
    if (!changed || busy) return;
    setBusy(true);
    setError(null);
    const submitted = value;
    const r = await saveProfile(app, { displayName: submitted });
    if (!mounted.current) return;
    if (!r.ok) {
      setBusy(false);
      Haptic.wall();
      return setError(r.message);
    }
    // Re-read first, so the field doesn't show the old name for a frame.
    await onSaved();
    if (!mounted.current) return;
    setBusy(false);
    Haptic.land();
    // Text typed while it saved stays as the new draft.
    setDraft((d) => (d === submitted ? null : d));
  };
  const pickUnit = async (next: WeightUnit) => {
    if (next === unit) return;
    const mine = ++ticket.current;
    setPendingUnit(next);
    setError(null);
    const r = await saveProfile(app, { weightUnit: next });
    // Only the latest tap decides what the keys show.
    if (!mounted.current || mine !== ticket.current) return;
    setPendingUnit(null);
    if (!r.ok) return setError(r.message);
    void onSaved();
  };
  return (
    <>
      <View style={styles.row}>
        <View style={styles.grow}>
          <Field
            label="Display name"
            size={42}
            value={value}
            onChangeText={(t) => {
              setDraft(t);
              setError(null);
            }}
            onSubmitEditing={() => void saveName()}
            maxLength={MAX_DISPLAY_NAME_LENGTH}
            autoCapitalize="words"
            returnKeyType="done"
          />
        </View>
        {(changed || busy) && (
          <Key
            glyph="check"
            tone="ink"
            busy={busy}
            onPress={() => void saveName()}
            a11y="Save name"
          />
        )}
      </View>
      {error ? <Fault text={error} /> : null}
      <View style={styles.row} accessibilityLabel="Weight unit">
        {(["kg", "lb"] as const).map((u) => (
          <Key
            key={u}
            wide
            label={u}
            a11y={u === "kg" ? "Kilograms" : "Pounds"}
            selected={unit === u}
            onPress={() => void pickUnit(u)}
          />
        ))}
      </View>
    </>
  );
}

const useStyles = themedStyles((c) => ({
  grow: { flex: 1 },
  row: { flexDirection: "row", gap: 10, alignItems: "center" },
  sub: { fontSize: 19, color: c.muted, fontWeight: "600" },
}));
