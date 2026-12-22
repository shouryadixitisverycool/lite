import type { Uuid } from "@lite/core";
import {
  type AccountApiResult,
  type AccountDevice,
  createServerInvite,
  listDevices,
  revokeDevice,
  type Session,
  signOut,
} from "@/account/client";
import { previewAccountApi } from "./preview";

/** The account calls Settings makes, bound to the signed-in session. */
export interface AccountApi {
  listDevices(): Promise<AccountApiResult<{ devices: AccountDevice[] }>>;
  revokeDevice(deviceId: Uuid): Promise<AccountApiResult>;
  createServerInvite(): Promise<
    AccountApiResult<{ code: string; expiresAt: string }>
  >;
  signOut(): Promise<AccountApiResult>;
}

export function accountApi(session: Session): AccountApi {
  const preview = previewAccountApi(session);
  if (preview) return preview;
  const auth = { serverUrl: session.serverUrl, token: session.token };
  return {
    listDevices: () => listDevices(auth),
    revokeDevice: (deviceId) => revokeDevice({ ...auth, deviceId }),
    createServerInvite: () => createServerInvite(auth),
    signOut: () => signOut(auth),
  };
}
