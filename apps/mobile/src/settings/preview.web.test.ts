import { describe, expect, it, vi } from "vitest";
import type { Session } from "@/account/client";

vi.hoisted(() => {
  (globalThis as { __DEV__?: boolean }).__DEV__ = true;
});
vi.mock("@/demo", () => ({ DEMO: false }));

import { previewAccountApi } from "./preview.web";

const session: Session = {
  serverUrl: "https://lite.example.com",
  user: {
    id: "00000000-0000-7000-8000-000000000001",
    username: "sam",
    createdAt: "2026-12-17T00:00:00Z",
  },
  deviceId: "00000000-0000-7000-8000-000000000002",
  token: "web-preview-token",
};

describe("previewAccountApi", () => {
  it("keeps a revoked device and a push choice for the next call", async () => {
    // Settings asks for the API again on each call.
    const api = () => {
      const found = previewAccountApi(session);
      if (!found) throw new Error("no preview");
      return found;
    };
    const names = async () => {
      const r = await api().listDevices();
      return r.ok ? r.devices.map((d) => d.name) : [];
    };
    const reactions = async () => {
      const r = await api().getPushSettings();
      return r.ok && r.settings.categories.reaction;
    };
    const before = await names();
    expect(await reactions()).toBe(false);
    await api().revokeDevice("00000000-0000-7000-8000-00000000d002");
    await api().setPushCategories({ reaction: true });
    expect(await names()).toEqual(before.filter((n) => n !== "iPad Air"));
    expect(await reactions()).toBe(true);
  });
});
