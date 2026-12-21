import type { Session } from "@/account/client";
import type { AppStore } from "@/data/app-store";
import type { AccountApi } from "./account-api";

/** Native builds never run the web preview. */
export function previewAccountApi(_session: Session): AccountApi | null {
  return null;
}

/** Native builds never run the web preview. Resolves true when it seeded something. */
export async function seedSettingsPreview(
  _app: Pick<AppStore, "session" | "store">,
): Promise<boolean> {
  return false;
}
