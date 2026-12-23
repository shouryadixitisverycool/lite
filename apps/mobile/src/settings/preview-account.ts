import type { Uuid } from "@lite/core";
import type { AccountDevice, Session } from "@/account/client";
import type { AccountApi } from "./account-api";

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Made-up devices and codes. Nothing here reaches a server. */
export function fakeAccountApi(session: Session): AccountApi {
  const now = Date.now();
  let devices: AccountDevice[] = [
    {
      id: session.deviceId,
      name: "Pixel 8",
      platform: "android",
      createdAt: new Date(now - 40 * 86_400_000).toISOString(),
      lastSeenAt: new Date(now).toISOString(),
      current: true,
    },
    {
      id: "00000000-0000-7000-8000-00000000d002",
      name: "iPad Air",
      platform: "ios",
      createdAt: new Date(now - 20 * 86_400_000).toISOString(),
      lastSeenAt: new Date(now - 3 * 86_400_000).toISOString(),
      current: false,
    },
    {
      id: "00000000-0000-7000-8000-00000000d003",
      name: "Galaxy S21",
      platform: "android",
      createdAt: new Date(now - 200 * 86_400_000).toISOString(),
      lastSeenAt: new Date(now - 45 * 86_400_000).toISOString(),
      current: false,
    },
  ];
  return {
    async listDevices() {
      await wait(300);
      return { ok: true, devices };
    },
    async revokeDevice(deviceId: Uuid) {
      await wait(300);
      devices = devices.filter((d) => d.id !== deviceId);
      return { ok: true };
    },
    async createServerInvite() {
      await wait(300);
      return {
        ok: true,
        code: "K7QM-2WXP",
        expiresAt: new Date(Date.now() + 7 * 86_400_000).toISOString(),
      };
    },
    async signOut() {
      return {
        ok: false,
        kind: "unreachable",
        message:
          "Couldn't reach the server. Check your connection and try again.",
      };
    },
  };
}
