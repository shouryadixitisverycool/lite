import type { Session } from "@/account/client";
import type { SyncLoop } from "@/sync/sync-loop";
import type { LocalDb } from "./app-store";

export interface PreviewBootstrap {
  session: Session;
  createSyncLoop(): SyncLoop;
}

/** Native builds never enter web preview mode. */
export async function bootstrapWebPreview(
  _local: LocalDb,
): Promise<PreviewBootstrap | null> {
  return null;
}
