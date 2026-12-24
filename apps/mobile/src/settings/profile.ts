import { MAX_DISPLAY_NAME_LENGTH, type WeightUnit } from "@lite/core";
import type { AppStore } from "@/data/app-store";
import { writeLocal } from "@/data/write";

export type ProfileFields = {
  displayName?: string;
  weightUnit?: WeightUnit;
  /** Saves on its own: an older server can't take it with the others. */
  privateByDefault?: boolean;
};

export type SaveProfileResult = { ok: true } | { ok: false; message: string };

/**
 * Writes a profile patch through the store and outbox, tells sync, and
 * re-reads the profile so `app.weightUnit` follows a unit change at once.
 */
export async function saveProfile(
  app: Pick<AppStore, "store" | "sync" | "writer" | "refreshProfile">,
  fields: ProfileFields,
): Promise<SaveProfileResult> {
  const patch: ProfileFields = {};
  if (fields.displayName !== undefined) {
    const name = fields.displayName.trim();
    if (!name) return { ok: false, message: "Enter a name your friends see." };
    if ([...name].length > MAX_DISPLAY_NAME_LENGTH)
      return {
        ok: false,
        message: `Keep it to ${MAX_DISPLAY_NAME_LENGTH} characters.`,
      };
    patch.displayName = name;
  }
  if (fields.weightUnit !== undefined) patch.weightUnit = fields.weightUnit;
  if (fields.privateByDefault !== undefined)
    patch.privateByDefault = fields.privateByDefault;
  if (Object.keys(patch).length === 0) return { ok: true };
  try {
    await writeLocal(app, (tx) => app.writer.patchProfile(tx, patch));
  } catch {
    return { ok: false, message: "Couldn't save. Try again." };
  }
  // Waited on, so the screen doesn't show the old unit between the write and the re-read.
  await app.refreshProfile();
  return { ok: true };
}
