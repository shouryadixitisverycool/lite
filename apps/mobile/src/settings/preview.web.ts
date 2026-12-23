import type { Session } from "@/account/client";
import type { AppStore } from "@/data/app-store";
import { PREVIEW_TOKEN } from "@/data/preview-data";
import type { AccountApi } from "./account-api";
import { fakeAccountApi } from "./preview-account";

// Dev-only stand-ins for the web preview (`?preview=1`, see apps/mobile/README.md),
// which has no server. They let Settings and the Hevy import render with data
// for PR screenshots. `&settings=errors` also seeds sync errors.

const isPreview = (session: Session) =>
  __DEV__ && session.token === PREVIEW_TOKEN;

const settingsMode = () =>
  typeof window === "undefined"
    ? null
    : new URLSearchParams(window.location.search).get("settings");

export function previewAccountApi(session: Session): AccountApi | null {
  return isPreview(session) ? fakeAccountApi(session) : null;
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
