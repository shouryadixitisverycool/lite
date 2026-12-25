import { Stack, useLocalSearchParams, useRouter } from "expo-router";
import { useEffect } from "react";
import { ActivityIndicator, ScrollView, View } from "react-native";
import { useAppStore } from "@/data/app-store";
import { DEMO } from "@/demo";
import {
  DevicesSection,
  ServerSection,
  SignOutSection,
} from "@/settings/account-sections";
import { Divider, Note, Row, Section } from "@/settings/components";
import { useSyncDiagnostics } from "@/settings/hooks";
import { plural, serverHost } from "@/settings/logic";
import { NotificationsSection } from "@/settings/notifications-section";
import { seedSettingsPreview } from "@/settings/preview";
import { PrivacySection } from "@/settings/privacy-section";
import { ProfileSection } from "@/settings/profile-section";
import { RestSection } from "@/settings/rest-section";
import { SyncSection } from "@/settings/sync-section";
import { ZenSection } from "@/settings/zen-section";
import { useTabRoom } from "@/ui/tab-room";
import { Text, themedStyles, useColors } from "@/ui/theme";

/** Profile, appearance, the rest timer, sync status and errors, the Hevy import, the server, devices and sign-out. */
export default function SettingsScreen() {
  const styles = useStyles();
  const c = useColors();
  const room = useTabRoom();
  const app = useAppStore();
  const router = useRouter();
  // The workout header's "the server rejected a change" opens the refused list.
  const { errors } = useLocalSearchParams<{ errors?: string }>();
  const { data: diag, refresh } = useSyncDiagnostics();

  // Dev-only: the web preview has no server, so it pretends the first sync happened.
  useEffect(() => {
    void seedSettingsPreview(app).then((seeded) => {
      if (seeded) void refresh();
    });
  }, [app, refresh]);

  // Empty when a setting was changed before the first sync brought the name.
  const savedName = diag?.profile?.displayName || null;
  const name = savedName ?? app.session.user.username;

  return (
    <ScrollView
      style={styles.flex}
      contentContainerStyle={[
        styles.screen,
        room > 0 && { paddingBottom: room },
      ]}
      keyboardShouldPersistTaps="handled"
    >
      <Stack.Screen options={{ title: "Settings" }} />
      <View style={styles.hero}>
        <View
          style={styles.avatar}
          importantForAccessibility="no-hide-descendants"
          accessibilityElementsHidden
        >
          <Text style={styles.avatarText}>
            {[...name.trim()][0]?.toUpperCase() ?? "?"}
          </Text>
        </View>
        <View style={styles.heroText}>
          <Text style={styles.heroName} numberOfLines={1}>
            {name}
          </Text>
          <Text style={styles.heroSub} numberOfLines={1}>
            @{app.session.user.username} · {serverHost(app.session.serverUrl)}
          </Text>
        </View>
      </View>

      {!diag ? (
        <ActivityIndicator color={c.primary} style={styles.loading} />
      ) : (
        <>
          <ProfileSection savedName={savedName} onSaved={refresh} />
          <PrivacySection
            saved={diag.profile?.privateByDefault ?? false}
            onSaved={refresh}
          />
          <Section title="Appearance">
            <Row
              title="Themes and navigation"
              chevron
              onPress={() => router.push("/settings/appearance")}
            />
          </Section>
          <RestSection />
          <ZenSection />
          <Section title="Gym">
            <Row
              title="Bars and plates"
              chevron
              onPress={() => router.push("/settings/gym")}
            />
          </Section>
          {/* The demo has no server or account. */}
          {!DEMO && (
            <>
              <SyncSection
                diag={diag}
                refresh={refresh}
                openErrors={errors === "1"}
              />
              <NotificationsSection />
            </>
          )}
          <Section title="Data">
            <Row
              title="Import from Hevy (CSV)"
              subtitle={
                diag.firstSyncDone
                  ? "Bring over your workout history"
                  : "Needs the first sync to finish"
              }
              chevron
              onPress={() => router.push("/settings/import-hevy")}
            />
            {diag.hevyDeletedSkippedCount > 0 && (
              <>
                <Divider />
                <View style={styles.note}>
                  <Note
                    text={`${plural(diag.hevyDeletedSkippedCount, "workout")} skipped because you deleted them`}
                  />
                </View>
              </>
            )}
          </Section>
          {!DEMO && (
            <>
              <ServerSection />
              <DevicesSection />
              <SignOutSection pending={diag.pendingOutboxCount} />
            </>
          )}
        </>
      )}
    </ScrollView>
  );
}

const useStyles = themedStyles((c) => ({
  flex: { flex: 1 },
  screen: { padding: 16, paddingBottom: 48, gap: 24 },
  loading: { marginTop: 32 },
  hero: { flexDirection: "row", alignItems: "center", gap: 14 },
  avatar: {
    width: 56,
    height: 56,
    borderRadius: 8,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: c.accent,
  },
  avatarText: { fontSize: 24, fontWeight: "700", color: c.onAccent },
  heroText: { flex: 1, gap: 2 },
  heroName: { fontSize: 22, fontWeight: "700" },
  heroSub: { fontSize: 14, color: c.muted },
  note: { padding: 12 },
}));
