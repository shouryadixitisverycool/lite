import { useRouter } from "expo-router";
import { useEffect } from "react";
import { View } from "react-native";
import { useAppStore } from "@/data/app-store";
import { Screen } from "@/iron/kit";
import { Reading } from "@/iron/missing";
import { Line } from "@/iron/parts";
import { useStage } from "@/iron/use-stage";
import { DevicesSection, SignOutSection } from "@/settings/account-sections";
import { useSyncDiagnostics } from "@/settings/hooks";
import { plural, serverHost } from "@/settings/logic";
import { seedSettingsPreview } from "@/settings/preview";
import { ProfileSection } from "@/settings/profile-section";
import { SyncSection } from "@/settings/sync-section";
import { themedStyles } from "@/ui/theme";

/** Profile, sync status and errors, the Hevy import, the server, devices and sign-out. */
export default function SettingsScreen() {
  const styles = useStyles();
  useStage();
  const app = useAppStore();
  const router = useRouter();
  const { data: diag, error, refresh } = useSyncDiagnostics();

  // Dev-only: the web preview has no server, so it pretends the first sync happened.
  useEffect(() => {
    void seedSettingsPreview(app).then((seeded) => {
      if (seeded) void refresh();
    });
  }, [app, refresh]);

  const { user, serverUrl } = app.session;
  return (
    <Screen title="Locker" scroll>
      {!diag ? (
        <Reading what="settings" error={error} onRetry={() => void refresh()} />
      ) : (
        <>
          <ProfileSection
            savedName={diag.profile?.displayName ?? null}
            onSaved={refresh}
          />
          <View style={styles.shelf}>
            <SyncSection diag={diag} refresh={refresh} />
            <Line
              glyph="link"
              label={serverHost(serverUrl)}
              detail={`@${user.username}`}
              accessibilityLabel={`Server ${serverHost(serverUrl)}, signed in as ${user.username}. Invite someone`}
              onPress={() => router.push("/add-friend")}
            />
            <Line
              glyph="inbox"
              label="Import from Hevy"
              detail={
                diag.hevyDeletedSkippedCount > 0
                  ? `${plural(diag.hevyDeletedSkippedCount, "workout")} skipped, you deleted them`
                  : null
              }
              onPress={() => router.push("/settings/import-hevy")}
            />
          </View>
          <View style={styles.shelf}>
            <DevicesSection />
          </View>
          <SignOutSection pending={diag.pendingOutboxCount} />
        </>
      )}
    </Screen>
  );
}

const useStyles = themedStyles((c) => ({
  // Each shelf of the locker ends in its steel lip.
  shelf: { borderBottomWidth: 8, borderBottomColor: c.well, paddingBottom: 6 },
}));
