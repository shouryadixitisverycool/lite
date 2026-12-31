import { useSyncDiagnostics } from "@/settings/hooks";
import { Page } from "@/settings/page";
import { WeightsSection } from "@/settings/weights-section";

/** kg or lb, and your gym's bars and plates. */
export default function WeightsScreen() {
  const { refresh } = useSyncDiagnostics();
  return (
    <Page title="Weights">
      <WeightsSection onSaved={refresh} />
    </Page>
  );
}
