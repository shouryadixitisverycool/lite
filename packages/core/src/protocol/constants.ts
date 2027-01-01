export const PROTOCOL_VERSION = 8 as const;
/**
 * The oldest server this app syncs with. It speaks that server's version and
 * holds back ops the server doesn't know (docs/sync-protocol.md, "A server
 * older than the app"). Set by hand per release, never PROTOCOL_VERSION - 1:
 * going lower needs a check of what the older server would get wrong.
 */
export const MIN_SERVER_PROTOCOL_VERSION = 3 as const;
/** The version that added `routine.weekdays`. Older servers reject the field. */
export const WEEKDAYS_PROTOCOL_VERSION = 4 as const;
/** The version that added `profile.privateByDefault`. */
export const PRIVATE_DEFAULT_PROTOCOL_VERSION = 5 as const;
/** The version that added the `exerciseNote` entity. Older servers reject it. */
export const EXERCISE_NOTES_PROTOCOL_VERSION = 5 as const;
/** The version that added a set's left and right side, and `routine.rightSides`. */
export const SPLIT_SETS_PROTOCOL_VERSION = 6 as const;
/** The version that added the `exerciseSetting` entity. Older servers reject it. */
export const EXERCISE_SETTINGS_PROTOCOL_VERSION = 7 as const;
/** The version that added the `inboxMark` entity and `invited` on friends. */
export const INBOX_PROTOCOL_VERSION = 8 as const;
export const WATCH_PROTOCOL_VERSION = 1 as const;
export const PROTOCOL_HEADER = "X-Lite-Protocol" as const;

export const MAX_PUSH_OPS = 200;
export const TARGET_PUSH_BYTES = 256 * 1024;
export const MAX_OP_FIELDS_BYTES = 16 * 1024;

export const MAX_TITLE_LENGTH = 100;
export const MAX_DISPLAY_NAME_LENGTH = 50;
export const MAX_NOTES_LENGTH = 2000;
/** In characters (code points), like the server counts them. */
export const MAX_COMMENT_LENGTH = 500;
export const MAX_COMMENTS_PER_PERSON_PER_WORKOUT = 50;
export const MAX_ROUTINE_EXERCISES = 50;
export const MAX_ROUTINE_SETS_PER_EXERCISE = 20;

export const DEFAULT_PULL_LIMIT = 1000;
export const MAX_PULL_LIMIT = 2000;

export const TRAINING_NOW_WINDOW_MS = 3 * 60 * 60 * 1000;
export const META_STALE_MS = 60 * 60 * 1000;

/** The least time between two raises of the protocol version. Each costs a full pull. */
export const VERSION_RAISE_RETRY_MS = 5 * 60 * 1000;

export const HTTP_BACKOFF_BASE_MS = 1000;
export const HTTP_BACKOFF_MAX_MS = 300_000;

export const LIVE_BACKOFF_BASE_MS = 1000;
export const LIVE_BACKOFF_MAX_MS = 60_000;
// Quiet window after a live nudge's cycle. The first nudge never waits for
// it. See "Client rules" in docs/sync/live-and-watch.md for how 75 ms was
// chosen.
export const LIVE_DEBOUNCE_MS = 75;
// The server writes a `ping` message on a 30 s ticker (LIVE_PING_INTERVAL_MS)
// with a 5 s write timeout. 50 s leaves 15 s of network and timer headroom past
// a slow write without waking the radio more often. See "Client rules" in
// docs/sync/live-and-watch.md.
export const LIVE_PING_INTERVAL_MS = 30_000;
export const LIVE_HEARTBEAT_TIMEOUT_MS = 50_000;

export const CLIENT_CONNECT_TIMEOUT_MS = 5_000;
// HTTP request timeouts. See "Timeouts" in docs/sync-protocol.md for how
// these were picked.
/** From sending a request to its response headers, for a small body. */
export const CLIENT_RESPONSE_START_TIMEOUT_MS = 6_000;
/** Extra response-start time per byte of request body: 1 s per 32 KiB. */
export const CLIENT_UPLOAD_MIN_BYTES_PER_S = 32 * 1024;
/** Longest gap between two chunks of a response body. */
export const CLIENT_IDLE_TIMEOUT_MS = 8_000;
/** Hard cap on one request, however steadily it moves. */
export const CLIENT_REQUEST_TOTAL_TIMEOUT_MS = 60_000;
/** Each consecutive timeout doubles the two timers above, up to this factor. */
export const CLIENT_TIMEOUT_MAX_SCALE = 2;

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
