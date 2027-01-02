import type { SyncDiagnostics } from "@lite/core";
import { View } from "react-native";
import { DEMO } from "@/demo";
import { PhonesSection, SignOutSection } from "@/settings/account-sections";
import { useSyncDiagnostics } from "@/settings/hooks";
import { Card, Page } from "@/settings/page";
import { SyncSection, useSyncStatus } from "@/settings/sync-section";
import { YouSection } from "@/settings/you-section";
import { themedStyles } from "@/ui/theme";

/** You and your name, the phones signed in, sync, and signing out. */
export default function AccountScreen() {
  const { diag, savedName, refresh } = useSyncDiagnostics();
  return (
    <Page title="Account">
      {diag && (
        <>
          <YouSection savedName={savedName} onSaved={refresh} />
          {/* The demo has no server or account. */}
          {!DEMO && <Technical diag={diag} refresh={refresh} />}
        </>
      )}
    </Page>
  );
}

/** Sync is a line under the phones, and a card of its own over them while something's wrong. */
function Technical(props: {
  diag: SyncDiagnostics;
  refresh: () => Promise<void>;
}) {
  const styles = useStyles();
  const status = useSyncStatus(props);
  const sync = <SyncSection {...props} status={status} />;
  return (
    <>
      {status.trouble && <Card>{sync}</Card>}
      <Card>
        <View>
          <PhonesSection />
          {!status.trouble && <View style={styles.sync}>{sync}</View>}
        </View>
      </Card>
      <SignOutSection pending={props.diag.pendingOutboxCount} />
    </>
  );
}

const useStyles = themedStyles((c) => ({
  sync: {
    marginTop: 8,
    paddingTop: 8,
    borderTopWidth: 1,
    borderColor: c.line,
  },
}));
