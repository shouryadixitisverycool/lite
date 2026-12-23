import type { Session } from "@/account/client";
import type { AppStore } from "@/data/app-store";
import { PREVIEW_TOKEN } from "@/data/preview-data";
import type { AccountApi } from "./account-api";
import { fakeAccountApi } from "./preview-account";

export function previewAccountApi(session: Session): AccountApi | null {
  return session.token === PREVIEW_TOKEN ? fakeAccountApi(session) : null;
}

/** The try-out app seeds everything at launch. */
export async function seedSettingsPreview(
  _app: Pick<AppStore, "session" | "store">,
): Promise<boolean> {
  return false;
}
