import { useFocusEffect, useRouter } from "expo-router";
import { useCallback, useRef } from "react";
import { ActivityIndicator } from "react-native";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { PUSH_CATEGORIES } from "@/account/client";
import { useAppStore } from "@/data/app-store";
import { DEMO } from "@/demo";
import { usePushSettings } from "@/push/hooks";
import { AccountRow } from "@/settings/account-sections";
import { LookSection } from "@/settings/appearance-sections";
import { Row } from "@/settings/components";
import { useSyncDiagnostics } from "@/settings/hooks";
import { friendsSummary, plural } from "@/settings/logic";
import { Card, Page } from "@/settings/page";
import { RestSection } from "@/settings/rest-section";
import { quietSupported } from "@/ui/rest-notification";
import { useColors } from "@/ui/theme";
import { useZen } from "@/workout/zen-store";

/** What people change most works right here. Everything else is a row that says what's set, and opens its own page. */
export default function SettingsScreen() {
  const c = useColors();
  const router = useRouter();
  const { weightUnit, session } = useAppStore();
  const { diag, savedName } = useSyncDiagnostics();

  return (
    // For the ruler of the rest.
    <GestureHandlerRootView>
      <Page title="Settings">
        <AccountRow name={savedName ?? session.user.username} diag={diag} />
        {!diag ? (
          <ActivityIndicator color={c.primary} />
        ) : (
          <>
            <RestSection />
            <LookSection />
            <Card tight>
              <FriendsRow onlyMe={diag.profile?.privateByDefault ?? false} />
              <ZenRow />
              <Row
                title="Weights"
                subtitle={`${weightUnit}, bars and plates`}
                chevron
                onPress={() => router.push("/settings/weights")}
              />
              <Row
                title="Import from Hevy"
                subtitle={
                  !diag.firstSyncDone
                    ? "Needs the first sync to finish"
                    : diag.hevyDeletedSkippedCount > 0
                      ? `${plural(diag.hevyDeletedSkippedCount, "workout")} skipped because you deleted them`
                      : null
                }
                chevron
                onPress={() => router.push("/settings/import-hevy")}
              />
            </Card>
          </>
        )}
      </Page>
    </GestureHandlerRootView>
  );
}

function FriendsRow({ onlyMe }: { onlyMe: boolean }) {
  const router = useRouter();
  const { state, reload } = usePushSettings();
  // The hook reads them itself the first time. After that, the Friends page may have changed them.
  const read = useRef(false);
  useFocusEffect(
    useCallback(() => {
      if (read.current) reload();
      read.current = true;
    }, [reload]),
  );
  const ready = !DEMO && state.kind === "ready";
  return (
    <Row
      title="Friends"
      subtitle={friendsSummary({
        onlyMe,
        blocked: ready && !state.allowed,
        alerts: ready
          ? PUSH_CATEGORIES.filter((c) => state.categories[c] === true).length
          : null,
      })}
      chevron
      onPress={() => router.push("/settings/friends")}
    />
  );
}

function ZenRow() {
  const router = useRouter();
  const { every, quiet, keepScreenOn } = useZen();
  const on = [
    every && "Every workout",
    quiet && quietSupported() && "Quiet",
    keepScreenOn && "Screen on",
  ].filter(Boolean);
  return (
    <Row
      title="Zen"
      subtitle={on.join(", ") || "Nothing on"}
      chevron
      onPress={() => router.push("/settings/zen")}
    />
  );
}
