import { useRouter } from "expo-router";
import { useEffect, useMemo } from "react";
import { ActivityIndicator, StyleSheet, View } from "react-native";
import { useCrew } from "@/crew/crew-store";
import { Place } from "@/crew/place";
import { useAppStore } from "@/data/app-store";
import {
  DevicesSection,
  ServerSection,
  SignOutSection,
} from "@/settings/account-sections";
import { Fact } from "@/settings/components";
import { useSyncDiagnostics } from "@/settings/hooks";
import { plural } from "@/settings/logic";
import { seedSettingsPreview } from "@/settings/preview";
import { ProfileSection } from "@/settings/profile-section";
import { SyncSection, useSyncState } from "@/settings/sync-section";
import type { CameraSpec, FigureSpec } from "@/stage/engine";
import { BodyTouch, stage } from "@/stage/stage";
import { Haptic } from "@/ui/haptic";
import { useRoom } from "@/ui/kit";

const CAMERA: CameraSpec = {
  at: [0, 0.92, 0],
  height: 2.12,
  width: 1.5,
  pitch: 0.16,
};

/** You, alone. The ring you stand in is sync. Pull down to sync, slide across to turn. */
export default function SettingsScreen() {
  const app = useAppStore();
  const router = useRouter();
  const { me, heatOf } = useCrew();
  const { data: diag, refresh } = useSyncDiagnostics();
  const sync = useSyncState(diag ?? null, refresh);

  // Dev-only: the web preview has no server, so it pretends the first sync happened.
  useEffect(() => {
    void seedSettingsPreview(app).then((seeded) => {
      if (seeded) void refresh();
    });
  }, [app, refresh]);

  const { progress, pulse } = sync.ring;
  const heat = heatOf(me.id);
  const figures = useMemo<FigureSpec[]>(
    () => [
      {
        id: me.id,
        person: me,
        at: [0, 0],
        move: "idle",
        heat,
        ring: { progress, tone: "ink", ...(pulse && { pulse }) },
      },
    ],
    [me, heat, progress, pulse],
  );
  const wave = () => {
    Haptic.touch();
    stage.play(me.id, "cheer", 1.1);
  };
  return (
    <Place
      person={me}
      figures={figures}
      camera={CAMERA}
      open={0.4}
      refreshing={sync.manual}
      onRefresh={sync.syncNow}
      touch={
        <BodyTouch
          id={me.id}
          style={styles.fill}
          label="You"
          {...(sync.summary && { valueText: sync.summary.title })}
          onMuscle={wave}
        />
      }
    >
      {!diag ? (
        <Loading />
      ) : (
        <>
          <ProfileSection
            savedName={diag.profile?.displayName ?? null}
            onSaved={refresh}
          />
          <View style={styles.gap} />
          <SyncSection diag={diag} refresh={refresh} sync={sync} />
          <Fact
            icon="file"
            title="Import from Hevy"
            sub={
              !diag.firstSyncDone
                ? "Needs the first sync"
                : diag.hevyDeletedSkippedCount > 0
                  ? `${plural(diag.hevyDeletedSkippedCount, "workout")} skipped because you deleted them`
                  : null
            }
            onPress={() => router.push("/settings/import-hevy")}
          />
          <View style={styles.gap} />
          <ServerSection />
          <DevicesSection />
          <View style={styles.gap} />
          <SignOutSection pending={diag.pendingOutboxCount} />
        </>
      )}
    </Place>
  );
}

function Loading() {
  const room = useRoom();
  return (
    <ActivityIndicator color={room.ink} accessibilityLabel="Loading settings" />
  );
}

const styles = StyleSheet.create({ fill: { flex: 1 }, gap: { height: 8 } });
