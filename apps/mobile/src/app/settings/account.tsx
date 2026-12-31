import { DEMO } from "@/demo";
import { DevicesSection, SignOutSection } from "@/settings/account-sections";
import { useSyncDiagnostics } from "@/settings/hooks";
import { Page } from "@/settings/page";
import { ProfileSection } from "@/settings/profile-section";
import { SyncSection } from "@/settings/sync-section";

/** Sync and what the server refused, your name, the phones signed in, and signing out. */
export default function AccountScreen() {
  const { diag, savedName, refresh } = useSyncDiagnostics();
  return (
    <Page title="Account">
      {diag && (
        <>
          {/* The demo has no server or account. */}
          {!DEMO && <SyncSection diag={diag} refresh={refresh} />}
          <ProfileSection savedName={savedName} onSaved={refresh} />
          {!DEMO && (
            <>
              <DevicesSection />
              <SignOutSection pending={diag.pendingOutboxCount} />
            </>
          )}
        </>
      )}
    </Page>
  );
}
