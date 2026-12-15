export const PROTOCOL_VERSION = 1 as const;
export const WATCH_PROTOCOL_VERSION = 1 as const;
export const PROTOCOL_HEADER = "X-Lite-Protocol" as const;

export const MAX_PUSH_OPS = 200;
export const TARGET_PUSH_BYTES = 256 * 1024;
export const MAX_PUSH_BYTES = 1024 * 1024;
export const MAX_OP_FIELDS_BYTES = 16 * 1024;

export const MAX_TITLE_LENGTH = 100;
export const MAX_DISPLAY_NAME_LENGTH = 50;
export const MAX_NOTES_LENGTH = 2000;
export const MAX_ROUTINE_EXERCISES = 50;
export const MAX_ROUTINE_SETS_PER_EXERCISE = 20;

export const DEFAULT_PULL_LIMIT = 1000;
export const MAX_PULL_LIMIT = 2000;

export const TRAINING_NOW_WINDOW_MS = 3 * 60 * 60 * 1000;
export const META_STALE_MS = 60 * 60 * 1000;

export const HTTP_BACKOFF_BASE_MS = 1000;
export const HTTP_BACKOFF_MAX_MS = 300_000;

export const LIVE_BACKOFF_BASE_MS = 1000;
export const LIVE_BACKOFF_MAX_MS = 60_000;
// Quiet window after a live nudge's cycle. The first nudge never waits for
// it. See "Client rules" in docs/sync/live-and-watch.md for how 75 ms was
// chosen.
export const LIVE_DEBOUNCE_MS = 75;
export const LIVE_HEARTBEAT_TIMEOUT_MS = 75_000;

export const CLIENT_CONNECT_TIMEOUT_MS = 5_000;
export const CLIENT_REQUEST_TIMEOUT_MS = 15_000;

export const WS_CLOSE_PROTOCOL_TOO_NEW = 4400;
export const WS_CLOSE_UNAUTHORIZED = 4401;
export const WS_CLOSE_PROTOCOL_TOO_OLD = 4426;

export const WATCH_STATE_PATH = "/lite/v1/state" as const;
export const WATCH_CMD_PATH_PREFIX = "/lite/v1/cmd/" as const;
export const WATCH_UPCOMING_LIMIT = 10;
export const WATCH_HANDLED_LIMIT = 100;
export const WATCH_INBOX_LIMIT = 500;
/** Wear Data Layer limit for one data item (`DataMap` payload), 100 KiB. */
export const WATCH_STATE_MAX_BYTES = 100 * 1024;
/** How long the phone waits to gather changes into one state write. About one frame. */
export const WATCH_PUBLISH_COALESCE_MS = 16;
