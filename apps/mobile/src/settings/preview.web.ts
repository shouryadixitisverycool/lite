import type { Uuid } from "@lite/core";
import type { AccountDevice, PushSettings, Session } from "@/account/client";
import type { AppStore } from "@/data/app-store";
import { DEMO } from "@/demo";
import type { AccountApi } from "./account-api";

// Stand-ins for the web preview and the browser demo (`?preview=1`, see apps/mobile/README.md),
// which has no server. They let Settings and the Hevy import render with data
// for PR screenshots. `&settings=errors` also seeds sync errors.

const PREVIEW_TOKEN = "web-preview-token";

const isPreview = (session: Session) =>
  (__DEV__ || DEMO) && session.token === PREVIEW_TOKEN;

const settingsMode = () =>
  typeof window === "undefined"
    ? null
    : new URLSearchParams(window.location.search).get("settings");

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

let api: AccountApi | null = null;

/** One for the whole visit, since Settings asks again on each call and a change has to stick. */
export function previewAccountApi(session: Session): AccountApi | null {
  if (!isPreview(session)) return null;
  api ??= createPreviewApi(session);
  return api;
}

function createPreviewApi(session: Session): AccountApi {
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
  const push: PushSettings = {
    enabled: true,
    firebase: null,
    categories: {
      friendStarted: true,
      friendFinished: true,
      friendPr: true,
      reaction: false,
      comment: true,
      answer: true,
      joined: true,
    },
  };
  return {
    async getPushSettings() {
      await wait(300);
      return { ok: true, settings: push };
    },
    async setPushCategories(changes) {
      push.categories = { ...push.categories, ...changes };
      return { ok: true, settings: push };
    },
    async listDevices() {
      await wait(300);
      return { ok: true, devices };
    },
    async revokeDevice(deviceId: Uuid) {
      await wait(300);
      devices = devices.filter((d) => d.id !== deviceId);
      return { ok: true };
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

let seeded = false;

/** Marks the first sync done (so the import opens) and, with `&settings=errors`, adds sync errors. */
export async function seedSettingsPreview(
  app: Pick<AppStore, "session" | "store">,
): Promise<boolean> {
  if (seeded || !isPreview(app.session)) return false;
  seeded = true;
  const now = Date.now();
  const withErrors = settingsMode() === "errors";
  await app.store.transaction(async (tx) => {
    await tx.setMetadata({
      firstSyncDone: true,
      ...(withErrors && {
        hevyDeletedSkippedIds: [
          "00000000-0000-5000-8000-00000000a001",
          "00000000-0000-5000-8000-00000000a002",
        ],
      }),
    });
    if (!withErrors) return;
    const errors = [
      {
        entity: "set" as const,
        code: "invalid_field",
        message: "reps must be between 0 and 1000",
        ago: 12,
      },
      {
        entity: "workout" as const,
        code: "deleted",
        message: "The workout was deleted on another device",
        ago: 3 * 60,
      },
      {
        entity: "customExercise" as const,
        code: "name_too_long",
        message: "name must be at most 100 characters",
        ago: 26 * 60,
      },
    ];
    // Oldest first, so the newest gets the highest rowid and lists first.
    for (const [i, e] of [...errors].reverse().entries())
      await tx.addSyncError({
        id: `00000000-0000-7000-8000-00000000f1${i}0`,
        opId: `00000000-0000-7000-8000-00000000f2${i}0`,
        entity: e.entity,
        rowId: `00000000-0000-7000-8000-00000000f3${i}0`,
        code: e.code,
        message: e.message,
        createdAt: now - e.ago * 60_000,
      });
  });
  return true;
}
