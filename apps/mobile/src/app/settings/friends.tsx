import { DEMO } from "@/demo";
import { InviteButton } from "@/settings/account-sections";
import { useSyncDiagnostics } from "@/settings/hooks";
import { NotificationsSection } from "@/settings/notifications-section";
import { Page } from "@/settings/page";
import { PrivacySection } from "@/settings/privacy-section";

/** Who sees your workouts, what you hear about theirs, and inviting someone. */
export default function FriendsSettingsScreen() {
  const { diag, refresh } = useSyncDiagnostics();
  return (
    <Page title="Friends">
      {diag && (
        <>
          <PrivacySection
            saved={diag.profile?.privateByDefault ?? false}
            onSaved={refresh}
          />
          {/* The demo has no server. */}
          {!DEMO && (
            <>
              <NotificationsSection />
              <InviteButton />
            </>
          )}
        </>
      )}
    </Page>
  );
}
