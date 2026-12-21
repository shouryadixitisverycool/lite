import type { SyncStoreTx } from "@lite/core";
import type { AppStore } from "./app-store";

/**
 * Runs one local write in a store transaction, then tells sync there's
 * something to push. Every screen writes through here.
 */
export async function writeLocal<T>(
  app: Pick<AppStore, "store" | "sync">,
  fn: (tx: SyncStoreTx) => Promise<T>,
): Promise<T> {
  const result = await app.store.transaction(fn);
  app.sync.trigger("local_write");
  return result;
}
