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

/** Over your shoulder, with your crew across the floor. */
const CAMERA: CameraSpec = {
  at: [0.12, 0.98, -0.6],
  height: 2.5,
  width: 2.2,
  pitch: 0.2,
};
const ACROSS: readonly (readonly [number, number])[] = [
  [0.5, -2.6],
  [1.35, -2.3],
  [-0.35, -3.3],
  [1.05, -3.7],
  [-1.25, -2.9],
];

/** You from behind, looking out at your crew. The ring you stand in is sync. Pull down to sync, slide across to turn. */
export default function SettingsScreen() {
  const app = useAppStore();
  const router = useRouter();
  const { me, heatOf, friends, personOf } = useCrew();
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
        at: [-0.42, 0],
        yaw: Math.PI + 0.3,
        move: "idle",
        heat,
        ring: { progress, tone: "ink", ...(pulse && { pulse }) },
      },
      ...friends.slice(0, ACROSS.length).map((f, i): FigureSpec => {
        const at = ACROSS[i] ?? [0, -3];
        return {
          id: f.owner.userId,
          person: personOf(f.owner.userId),
          at,
          yaw: Math.atan2(-0.42 - at[0], -at[1]),
          heat: heatOf(f.owner.userId),
        };
      }),
    ],
    [friends, heat, heatOf, me, personOf, progress, pulse],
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
      floor={{ radius: 3.6, at: [0.2, -1.6] }}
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
