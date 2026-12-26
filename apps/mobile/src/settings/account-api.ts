import type { Uuid } from "@lite/core";
import {
  type AccountApiResult,
  type AccountDevice,
  getPushSettings,
  listDevices,
  type PushCategory,
  type PushSettings,
  revokeDevice,
  type Session,
  setPushCategory,
  signOut,
} from "@/account/client";
import { previewAccountApi } from "./preview";

/** The account calls Settings makes, bound to the signed-in session. */
export interface AccountApi {
  listDevices(): Promise<AccountApiResult<{ devices: AccountDevice[] }>>;
  revokeDevice(deviceId: Uuid): Promise<AccountApiResult>;
  getPushSettings(): Promise<AccountApiResult<{ settings: PushSettings }>>;
  setPushCategory(
    category: PushCategory,
    on: boolean,
  ): Promise<AccountApiResult>;
  signOut(): Promise<AccountApiResult>;
}

export function accountApi(session: Session): AccountApi {
  const preview = previewAccountApi(session);
  if (preview) return preview;
  const auth = { serverUrl: session.serverUrl, token: session.token };
  return {
    listDevices: () => listDevices(auth),
    revokeDevice: (deviceId) => revokeDevice({ ...auth, deviceId }),
    getPushSettings: () => getPushSettings(auth),
    setPushCategory: (category, on) =>
      setPushCategory({ ...auth, category, on }),
    signOut: () => signOut(auth),
  };
}
