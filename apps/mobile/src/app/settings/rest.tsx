import { Page } from "@/settings/page";
import { RestExtras } from "@/settings/rest-section";

/** How the rest counts and alerts, past what Settings shows. Kept on this phone. */
export default function RestScreen() {
  return (
    <Page title="Rest">
      <RestExtras />
    </Page>
  );
}
