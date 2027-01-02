import type {
  SyncBlockState,
  SyncDiagnostics,
  SyncEngineState,
} from "@lite/core";
import { groupDigits } from "../friends/stats";
import type { ConnectionId, ConnectionState } from "../sync/connection";
import { connectionText } from "../sync/connection-text";
import type { IconName } from "../ui/icon-glyphs";
import { plural, refusedTitle } from "./logic";

/** `trouble` fixes itself, and `error` needs someone. */
export type SyncTone = "ok" | "busy" | "waiting" | "trouble" | "error";

export interface SyncSummary {
  title: string;
  detail: string | null;
  tone: SyncTone;
  /** With trouble or an error. */
  icon: IconName | null;
}

/** These go on beside sync as usual, or are over. */
const NO_TROUBLE: ReadonlySet<ConnectionId> = new Set([
  "back",
  "connecting",
  "rejected",
  "waiting",
]);

/**
 * How sync is going, in a title and a sentence or two. The connection's words say why it
 * stopped, the same as on every other screen. Without trouble the counts on this phone decide.
 */
export function syncSummary(
  diag: Pick<
    SyncDiagnostics,
    "firstSyncDone" | "pendingOutboxCount" | "heldOutboxCount"
  >,
  engine: Pick<SyncEngineState, "status" | "block" | "nextRetryAtMs">,
  connection: ConnectionState | null,
  nowMs: number,
): SyncSummary {
  const busy = engine.status === "syncing";
  const pending =
    diag.pendingOutboxCount > 0
      ? `${plural(diag.pendingOutboxCount, "change")} waiting.`
      : null;
  if (connection && !NO_TROUBLE.has(connection.id)) {
    const { kind, icon, title, detail } = connectionText(connection);
    return {
      title,
      detail: [detail, serverSaid(engine.block), retry(engine, nowMs), pending]
        .filter(Boolean)
        .join(" "),
      tone: kind === "act" ? "error" : "trouble",
      icon,
    };
  }
  if (!diag.firstSyncDone)
    return {
      title: "Waiting for first sync",
      detail: busy
        ? SYNCING
        : "Your workouts from the server download on the first sync. Logging works in the meantime.",
      tone: busy ? "busy" : "waiting",
      icon: null,
    };
  if (diag.pendingOutboxCount > 0)
    return {
      title: plural(diag.pendingOutboxCount, "pending change"),
      detail: busy
        ? SYNCING
        : diag.heldOutboxCount === 0
          ? "They upload on the next sync."
          : diag.heldOutboxCount === diag.pendingOutboxCount
            ? "Waiting for a server update."
            : `${groupDigits(diag.heldOutboxCount)} waiting for a server update.`,
      tone: busy ? "busy" : "waiting",
      icon: null,
    };
  return {
    title: "Synced",
    detail: busy ? SYNCING : null,
    tone: "ok",
    icon: null,
  };
}

const SYNCING = "Syncing now…";

/** The line under your name in Settings. Refused changes come first, because only you can clear them. */
export const accountStatus = (
  diag: Pick<SyncDiagnostics, "totalErrorCount">,
  summary: SyncSummary,
): string =>
  diag.totalErrorCount > 0 ? refusedTitle(diag.totalErrorCount) : summary.title;

function serverSaid(block: SyncBlockState | null): string | null {
  return block?.kind === "client_error" && block.message
    ? `It said: ${block.message}`
    : null;
}

function retry(
  engine: Pick<SyncEngineState, "status" | "nextRetryAtMs">,
  nowMs: number,
): string | null {
  if (engine.status !== "backoff") return null;
  if (engine.nextRetryAtMs === null || engine.nextRetryAtMs <= nowMs)
    return "Retrying soon.";
  const s = Math.ceil((engine.nextRetryAtMs - nowMs) / 1000);
  return s < 60
    ? `Retrying in ${s}s.`
    : `Retrying in ${Math.ceil(s / 60)} min.`;
}
