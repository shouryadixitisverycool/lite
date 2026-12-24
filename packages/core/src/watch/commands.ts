import {
  WATCH_CMD_PATH_PREFIX,
  WATCH_INBOX_LIMIT,
  WATCH_PROTOCOL_VERSION,
} from "../protocol/constants.ts";
import { isValidUuid } from "../protocol/ids.ts";
import type { Uuid, WatchCommandPayload } from "../protocol/types.ts";
import type { SyncStoreTx, WatchInboxEntry } from "../sync/store.ts";
import {
  RepsMissingError,
  type SetActions,
  TimeMissingError,
} from "../workout/set-actions.ts";
import { SideMissingError, SideNotFoundError } from "../workout/split-sets.ts";
import { compareMsgIds } from "./state.ts";

/** One `/lite/v1/cmd/<msgId>` data item as the native module hands it over. */
export interface WatchCommandItem {
  path: string;
  /** The item's bytes decoded as UTF-8. */
  data: string;
}

export type ParsedWatchCommand =
  | { kind: "command"; command: WatchCommandPayload }
  /** `v` above what the phone knows. Leave the item in the Data Layer, unprocessed. */
  | { kind: "too_new"; v: number }
  /**
   * Not a command this phone can run. With a usable `msgId` the phone records `invalid` so the
   * watch drops it from its pending list. Without one, the phone only deletes the item.
   */
  | { kind: "invalid"; msgId: Uuid | null; why: string };

const UTC_TIMESTAMP_RE =
  /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,9}))?Z$/;

/**
 * Parses an RFC 3339 UTC timestamp with a 4-digit year and 0 to 9 fraction digits, and returns
 * it in the protocol's form (`toISOString()`, milliseconds). Returns null for anything else,
 * including dates that don't exist (Feb 30, 24:00), which JavaScript would roll over and the
 * server's parser rejects. Accepting 0 digits matters: Kotlin's `Instant.toString()` drops the
 * fraction on a whole second.
 */
export function normalizeTimestamp(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const m = UTC_TIMESTAMP_RE.exec(value);
  if (!m) return null;
  const whole = m[1] as string;
  const base = Date.parse(`${whole}Z`);
  if (!Number.isFinite(base)) return null;
  const iso = new Date(base).toISOString();
  if (iso.slice(0, 19) !== whole) return null;
  const ms = Number((m[2] ?? "").padEnd(3, "0").slice(0, 3));
  return new Date(base + ms).toISOString();
}

function uuidField(value: unknown): Uuid | null {
  return typeof value === "string" && isValidUuid(value)
    ? value.toLowerCase()
    : null;
}

export function msgIdFromPath(path: string): Uuid | null {
  if (!path.startsWith(WATCH_CMD_PATH_PREFIX)) return null;
  return uuidField(path.slice(WATCH_CMD_PATH_PREFIX.length));
}

export function parseWatchCommand(
  item: WatchCommandItem,
  phoneMaxV: number = WATCH_PROTOCOL_VERSION,
): ParsedWatchCommand {
  const pathMsgId = msgIdFromPath(item.path);
  let raw: unknown;
  try {
    raw = JSON.parse(item.data);
  } catch {
    return { kind: "invalid", msgId: pathMsgId, why: "json" };
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return { kind: "invalid", msgId: pathMsgId, why: "shape" };
  }
  const obj = raw as Record<string, unknown>;
  const v = obj.v;
  if (typeof v === "number" && Number.isInteger(v) && v > phoneMaxV) {
    return { kind: "too_new", v };
  }
  const msgId = uuidField(obj.msgId);
  const setId = uuidField(obj.setId);
  const workoutId = uuidField(obj.workoutId);
  const bad = (why: string): ParsedWatchCommand => ({
    kind: "invalid",
    // The watch tracks a pending command by the ID in its path, so that is the one to answer.
    msgId: pathMsgId ?? msgId,
    why,
  });

  if (v !== 1) return bad("v");
  if (msgId === null) return bad("msgId");
  if (pathMsgId !== msgId) return bad("path");
  if (setId === null || workoutId === null) return bad("ids");
  const { side = null } = obj;
  if (side !== null && side !== "left" && side !== "right") return bad("side");
  const target: { workoutId: Uuid; setId: Uuid; side?: "left" | "right" } = {
    workoutId,
    setId,
  };
  if (side !== null) target.side = side;

  switch (obj.t) {
    case "setDone": {
      const completedAt = normalizeTimestamp(obj.completedAt);
      if (completedAt === null) return bad("completedAt");
      return {
        kind: "command",
        command: { v: 1, msgId, t: "setDone", ...target, completedAt },
      };
    }
    case "setUndone":
      return {
        kind: "command",
        command: { v: 1, msgId, t: "setUndone", ...target },
      };
    default:
      return bad("t");
  }
}

export interface ApplyCommandContext {
  selfUserId: Uuid;
  actions: SetActions;
  now: () => number;
  inboxLimit?: number;
}

export interface ApplyCommandResult {
  entry: WatchInboxEntry;
  /** True when `watch_inbox` already had this msgId and nothing was written. */
  duplicate: boolean;
}

/**
 * Step 3 of "How a watch tap reaches the outbox", for one command. Call inside one store
 * transaction: the set write, its outbox op and the inbox row commit together or not at all.
 */
export async function applyWatchCommandInTx(
  tx: SyncStoreTx,
  command: WatchCommandPayload,
  ctx: ApplyCommandContext,
): Promise<ApplyCommandResult> {
  const msgId = command.msgId.toLowerCase();
  const setId = command.setId.toLowerCase();
  const workoutId = command.workoutId.toLowerCase();
  const side = command.side ?? null;
  const existing = await tx.getWatchInboxEntry(msgId);
  if (existing) return { entry: existing, duplicate: true };

  const record = async (
    ok: boolean,
    reason: string | null,
  ): Promise<ApplyCommandResult> => {
    const entry: WatchInboxEntry = {
      msgId,
      setId,
      side,
      ok,
      reason,
      handledAt: ctx.now(),
    };
    await tx.insertWatchInboxEntry(entry, ctx.inboxLimit ?? WATCH_INBOX_LIMIT);
    return { entry, duplicate: false };
  };

  const latest = await tx.getLatestWatchInboxMsgIdForSet(setId, side);
  if (latest !== null && compareMsgIds(latest, msgId) > 0) {
    // A newer command for this set or side already applied. This one arrived late.
    return record(true, null);
  }

  const workout = await tx.getWorkout(workoutId);
  if (!workout || workout.ownerId !== ctx.selfUserId) {
    return record(false, "set_removed");
  }
  if (workout.finishedAt !== null) {
    return record(false, "workout_finished");
  }
  const set = await tx.getSet(setId);
  if (!set || set.workoutId !== workout.id || set.ownerId !== ctx.selfUserId) {
    return record(false, "set_removed");
  }

  try {
    if (command.t === "setDone") {
      await ctx.actions.completeSet(tx, setId, command.completedAt, side);
    } else {
      await ctx.actions.uncompleteSet(tx, setId, side);
    }
  } catch (e) {
    if (e instanceof RepsMissingError) return record(false, "reps_missing");
    if (e instanceof TimeMissingError) return record(false, "time_missing");
    if (e instanceof SideMissingError) return record(false, "side_missing");
    if (e instanceof SideNotFoundError) return record(false, "side_removed");
    throw e;
  }
  return record(true, null);
}

/** Records an `invalid` result for a command that failed to parse. */
export async function recordInvalidCommandInTx(
  tx: SyncStoreTx,
  msgId: Uuid,
  ctx: Pick<ApplyCommandContext, "now" | "inboxLimit">,
): Promise<ApplyCommandResult> {
  msgId = msgId.toLowerCase();
  const existing = await tx.getWatchInboxEntry(msgId);
  if (existing) return { entry: existing, duplicate: true };
  // setId stays null so a broken command never shadows a real one for the same set.
  const entry: WatchInboxEntry = {
    msgId,
    setId: null,
    side: null,
    ok: false,
    reason: "invalid",
    handledAt: ctx.now(),
  };
  await tx.insertWatchInboxEntry(entry, ctx.inboxLimit ?? WATCH_INBOX_LIMIT);
  return { entry, duplicate: false };
}
