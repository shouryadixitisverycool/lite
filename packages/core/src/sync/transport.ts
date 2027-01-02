import {
  CLIENT_IDLE_TIMEOUT_MS,
  CLIENT_REQUEST_TOTAL_TIMEOUT_MS,
  CLIENT_RESPONSE_START_TIMEOUT_MS,
  CLIENT_TIMEOUT_MAX_SCALE,
  CLIENT_UPLOAD_MIN_BYTES_PER_S,
  DEFAULT_PULL_LIMIT,
  PROTOCOL_HEADER,
} from "../protocol/constants.ts";
import type {
  ApiErrorBody,
  MetaResponse,
  PullResponse,
  PushRequest,
  PushResponse,
} from "../protocol/types.ts";
import { utf8ByteLength } from "../protocol/utf8.ts";
import { parseRetryAfterMs } from "./backoff.ts";

export interface PullRequestParams {
  cursor: string | null;
  limit?: number;
}

export interface HttpOkResult<T> {
  ok: true;
  status: number;
  data: T;
}

export interface HttpErrorResult {
  ok: false;
  kind: "http";
  status: number;
  errorBody: ApiErrorBody | null;
  retryAfterMs: number | null;
  /** A success whose body wasn't JSON, like a Wi-Fi sign-in page. `status` is 500 then. */
  notJson?: true;
}

/** Which request timer fired. See "Timeouts" in docs/sync-protocol.md. */
export type RequestTimeoutKind = "response_start" | "idle" | "total";

export interface NetworkErrorResult {
  ok: false;
  kind: "network";
  message: string;
  /** Set when the client gave up on a request, unset for other network errors. */
  timeout?: RequestTimeoutKind;
  cause?: unknown;
}

export type HttpResult<T> =
  HttpOkResult<T> | HttpErrorResult | NetworkErrorResult;

export interface SyncTransport {
  getMeta(): Promise<HttpResult<MetaResponse>>;
  push(
    request: PushRequest,
    protocolVersion: number,
  ): Promise<HttpResult<PushResponse>>;
  pull(
    params: PullRequestParams,
    protocolVersion: number,
  ): Promise<HttpResult<PullResponse>>;
}

export interface FetchHeadersLike {
  get(name: string): string | null;
}

export interface ReadableStreamReaderLike {
  read(): Promise<{ done: boolean; value?: Uint8Array }>;
  cancel?(reason?: unknown): Promise<void>;
}

export interface FetchResponseLike {
  status: number;
  headers: FetchHeadersLike;
  text(): Promise<string>;
  /**
   * The streaming body, where the fetch exposes one (Node, browsers,
   * `expo/fetch`). The idle timer needs it to see progress. Without it the
   * body is read with text() under the total cap only.
   */
  body?: unknown;
}

function streamReader(body: unknown): ReadableStreamReaderLike | null {
  if (
    typeof body === "object" &&
    body !== null &&
    typeof (body as { getReader?: unknown }).getReader === "function"
  ) {
    return (body as { getReader(): ReadableStreamReaderLike }).getReader();
  }
  return null;
}

export interface FetchRequestInitLike {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  signal?: unknown;
}

export type FetchLike = (
  input: string,
  init?: FetchRequestInitLike,
) => Promise<FetchResponseLike>;

interface AbortControllerLike {
  readonly signal: unknown;
  abort(): void;
}

interface TextDecoderLike {
  decode(input?: Uint8Array, options?: { stream?: boolean }): string;
}

interface GlobalTimerLike {
  setTimeout?: (cb: () => void, ms: number) => unknown;
  clearTimeout?: (handle: unknown) => void;
  AbortController?: new () => AbortControllerLike;
  TextDecoder?: new (label?: string) => TextDecoderLike;
  fetch?: FetchLike;
}

/** Timer source for request timeouts. Same shape as SyncScheduler. */
export interface TransportScheduler {
  setTimeout(callback: () => void, delayMs: number): unknown;
  clearTimeout(handle: unknown): void;
}

export interface FetchSyncTransportOptions {
  baseUrl: string;
  getToken: () => string | null | Promise<string | null>;
  /**
   * Must resolve when the response headers arrive and expose `body.getReader()`
   * for the idle timer to work (Node, browsers, `expo/fetch`). Pass
   * `streaming: false` if using React Native's built-in fetch, which buffers
   * the whole body before resolving.
   */
  fetch?: FetchLike;
  /**
   * Whether `fetch` resolves at response headers and streams `body`. Default
   * `true`. When `false`, only `totalTimeoutMs` is enforced so slow downloads
   * are not cut by the 6 s response-start timer.
   */
  streaming?: boolean;
  /** Request sent to response headers, for a small body. Default 6 s. */
  responseStartTimeoutMs?: number;
  /** Added to the response-start timer per byte of request body. Default 32 KiB/s. */
  uploadMinBytesPerSecond?: number;
  /** Longest silence between response body chunks. Default 8 s. */
  idleTimeoutMs?: number;
  /** Cap on a whole request. Default 60 s. */
  totalTimeoutMs?: number;
  /** Each consecutive timeout doubles the start and idle timers, up to this factor. Default 2. */
  maxTimeoutScale?: number;
  scheduler?: TransportScheduler;
  now?: () => number;
}

class RequestTimeoutError extends Error {
  readonly timeoutKind: RequestTimeoutKind;

  constructor(timeoutKind: RequestTimeoutKind, afterMs: number) {
    super(
      timeoutKind === "response_start"
        ? `Request timed out: no response after ${afterMs}ms`
        : timeoutKind === "idle"
          ? `Request timed out: response stalled for ${afterMs}ms`
          : `Request timed out after ${afterMs}ms`,
    );
    this.name = "RequestTimeoutError";
    this.timeoutKind = timeoutKind;
  }
}

function defaultTransportScheduler(): TransportScheduler {
  const g = globalThis as unknown as GlobalTimerLike;
  return {
    setTimeout(callback, delayMs) {
      if (typeof g.setTimeout !== "function") {
        return undefined;
      }
      return g.setTimeout(callback, delayMs);
    },
    clearTimeout(handle) {
      if (handle !== undefined && typeof g.clearTimeout === "function") {
        g.clearTimeout(handle);
      }
    },
  };
}

function parseJsonSafe(text: string): unknown | undefined {
  if (text.trim().length === 0) {
    return undefined;
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

function asApiErrorBody(value: unknown): ApiErrorBody | null {
  if (
    typeof value !== "object" ||
    value === null ||
    typeof (value as { error?: unknown }).error !== "string"
  ) {
    return null;
  }
  const obj = value as Record<string, unknown>;
  const result: ApiErrorBody = {
    error: obj.error as string,
  };
  if (typeof obj.message === "string") {
    result.message = obj.message;
  }
  if (typeof obj.minProtocolVersion === "number") {
    result.minProtocolVersion = obj.minProtocolVersion;
  }
  if (typeof obj.protocolVersion === "number") {
    result.protocolVersion = obj.protocolVersion;
  }
  return result;
}

/**
 * Portable fetch-backed SyncTransport.
 * Uses globalThis.fetch by default and works in plain Node 24+ and React Native / Expo.
 */
export function createFetchSyncTransport(
  options: FetchSyncTransportOptions,
): SyncTransport {
  const baseUrl = options.baseUrl.replace(/\/+$/, "");
  const responseStartMs =
    options.responseStartTimeoutMs ?? CLIENT_RESPONSE_START_TIMEOUT_MS;
  const uploadBytesPerS =
    options.uploadMinBytesPerSecond ?? CLIENT_UPLOAD_MIN_BYTES_PER_S;
  const idleMs = options.idleTimeoutMs ?? CLIENT_IDLE_TIMEOUT_MS;
  const totalMs = options.totalTimeoutMs ?? CLIENT_REQUEST_TOTAL_TIMEOUT_MS;
  const maxScale = Math.max(
    1,
    options.maxTimeoutScale ?? CLIENT_TIMEOUT_MAX_SCALE,
  );
  const streaming = options.streaming ?? true;
  const scheduler = options.scheduler ?? defaultTransportScheduler();
  const now = options.now ?? (() => Date.now());
  // Consecutive requests that timed out. A link too slow for the base timers
  // gets more time on each retry instead of timing out forever. Any request
  // that gets a whole response resets it.
  let consecutiveTimeouts = 0;

  function resolveFetch(): FetchLike {
    if (options.fetch) {
      return options.fetch;
    }
    const g = globalThis as unknown as GlobalTimerLike;
    if (typeof g.fetch !== "function") {
      throw new Error(
        "globalThis.fetch is unavailable; pass a custom fetch implementation.",
      );
    }
    return g.fetch.bind(globalThis);
  }

  async function requestJson<T>(
    path: string,
    init: {
      method: "GET" | "POST";
      protocolVersion: number | null;
      requireAuth: boolean;
      body?: string;
    },
  ): Promise<HttpResult<T>> {
    const headers: Record<string, string> = {
      Accept: "application/json",
    };

    if (init.requireAuth) {
      let token: string | null;
      try {
        token = await options.getToken();
      } catch (error) {
        return {
          ok: false,
          kind: "network",
          message:
            error instanceof Error
              ? error.message
              : "Failed to load auth token",
          cause: error,
        };
      }
      if (!token) {
        return {
          ok: false,
          kind: "http",
          status: 401,
          errorBody: {
            error: "unauthorized",
            message: "Missing auth token.",
          },
          retryAfterMs: null,
        };
      }
      headers.Authorization = `Bearer ${token}`;
    }

    if (init.protocolVersion !== null) {
      headers[PROTOCOL_HEADER] = String(init.protocolVersion);
    }

    if (init.body !== undefined) {
      headers["Content-Type"] = "application/json";
    }

    const g = globalThis as unknown as GlobalTimerLike;
    const controller =
      typeof g.AbortController === "function" ? new g.AbortController() : null;

    const scale = Math.min(maxScale, 2 ** consecutiveTimeouts);
    const bodyBytes = init.body !== undefined ? utf8ByteLength(init.body) : 0;
    const startLimitMs = Math.round(
      responseStartMs * scale +
        (uploadBytesPerS > 0 ? (bodyBytes * 1000) / uploadBytesPerS : 0),
    );
    const idleLimitMs = idleMs * scale;

    // Every timer rejects `expired`, and every await below races against it,
    // so a fetch that ignores the abort signal still can't hang the cycle.
    let fail: (error: RequestTimeoutError) => void = () => {};
    const expired = new Promise<never>((_, reject) => {
      fail = reject;
    });
    expired.catch(() => {});
    const state: { timedOut: RequestTimeoutError | null } = { timedOut: null };
    const fire = (kind: RequestTimeoutKind, afterMs: number) => () => {
      if (state.timedOut !== null) {
        return;
      }
      const error = new RequestTimeoutError(kind, afterMs);
      state.timedOut = error;
      controller?.abort();
      fail(error);
    };
    const clear = (handle: unknown) => {
      if (handle !== undefined) {
        scheduler.clearTimeout(handle);
      }
    };
    let phaseTimer: unknown;
    const armPhase = (kind: RequestTimeoutKind, ms: number) => {
      clear(phaseTimer);
      phaseTimer =
        ms > 0 ? scheduler.setTimeout(fire(kind, ms), ms) : undefined;
    };
    const totalTimer =
      totalMs > 0
        ? scheduler.setTimeout(fire("total", totalMs), totalMs)
        : undefined;
    if (streaming) {
      armPhase("response_start", startLimitMs);
    }
    let reader: ReadableStreamReaderLike | null = null;
    let response: FetchResponseLike | null = null;
    let responseConsumed = false;

    try {
      const fetchFn = resolveFetch();
      const fetchPromise = fetchFn(`${baseUrl}${path}`, {
        method: init.method,
        headers,
        ...(init.body !== undefined ? { body: init.body } : {}),
        ...(controller ? { signal: controller.signal } : {}),
      });
      // If a timer fires before fetch settles (e.g. a fetch that ignores
      // AbortSignal), cancel any late response body so it does not leak a socket.
      void fetchPromise.then(
        (res) => {
          if (!responseConsumed && state.timedOut !== null) {
            try {
              streamReader(res.body)
                ?.cancel?.(state.timedOut)
                ?.catch(() => {});
            } catch {
              // Ignore streams that throw synchronously on getReader/cancel.
            }
          }
        },
        () => {},
      );
      response = await Promise.race([fetchPromise, expired]);
      responseConsumed = true;

      let text: string;
      const Decoder = g.TextDecoder;
      reader =
        streaming && typeof Decoder === "function"
          ? streamReader(response.body)
          : null;
      if (reader !== null && Decoder !== undefined) {
        armPhase("idle", idleLimitMs);
        const decoder = new Decoder("utf-8");
        const parts: string[] = [];
        for (;;) {
          const chunk: { done: boolean; value?: Uint8Array } =
            await Promise.race([reader.read(), expired]);
          if (chunk.done) {
            break;
          }
          armPhase("idle", idleLimitMs);
          if (chunk.value !== undefined) {
            parts.push(decoder.decode(chunk.value, { stream: true }));
          }
        }
        parts.push(decoder.decode());
        reader = null;
        text = parts.join("");
      } else {
        // No stream to watch, so only the total cap applies to the body.
        armPhase("idle", 0);
        text = await Promise.race([response.text(), expired]);
      }
      consecutiveTimeouts = 0;
      const parsed = parseJsonSafe(text);

      if (response.status >= 200 && response.status < 300) {
        if (parsed === undefined) {
          return {
            ok: false,
            kind: "http",
            status: 500,
            errorBody: {
              error: "internal",
              message: "Invalid JSON response from server.",
            },
            retryAfterMs: null,
            notJson: true,
          };
        }
        return {
          ok: true,
          status: response.status,
          data: parsed as T,
        };
      }

      const retryAfterMs = parseRetryAfterMs(
        response.headers.get("retry-after"),
        now(),
      );

      return {
        ok: false,
        kind: "http",
        status: response.status,
        errorBody: asApiErrorBody(parsed),
        retryAfterMs,
      };
    } catch (error) {
      if (reader !== null) {
        const pending = reader.cancel?.(state.timedOut ?? error);
        pending?.catch(() => {});
        reader = null;
      } else if (state.timedOut !== null && response !== null) {
        try {
          streamReader(response.body)
            ?.cancel?.(state.timedOut)
            ?.catch(() => {});
        } catch {
          // Body may already be locked by response.text().
        }
      }
      const timeout = state.timedOut;
      if (timeout !== null) {
        consecutiveTimeouts += 1;
        return {
          ok: false,
          kind: "network",
          message: timeout.message,
          timeout: timeout.timeoutKind,
          cause: error,
        };
      }
      return {
        ok: false,
        kind: "network",
        message:
          error instanceof Error ? error.message : "Network request failed",
        cause: error,
      };
    } finally {
      clear(phaseTimer);
      clear(totalTimer);
    }
  }

  return {
    getMeta() {
      return requestJson<MetaResponse>("/v1/meta", {
        method: "GET",
        protocolVersion: null,
        requireAuth: false,
      });
    },

    push(request, protocolVersion) {
      return requestJson<PushResponse>("/v1/sync/push", {
        method: "POST",
        protocolVersion,
        requireAuth: true,
        body: JSON.stringify(request),
      });
    },

    pull(params, protocolVersion) {
      const limit = params.limit ?? DEFAULT_PULL_LIMIT;
      const queryParts: string[] = [];
      if (params.cursor !== null) {
        queryParts.push(`cursor=${encodeURIComponent(params.cursor)}`);
      }
      queryParts.push(`limit=${encodeURIComponent(String(limit))}`);
      return requestJson<PullResponse>(
        `/v1/sync/pull?${queryParts.join("&")}`,
        {
          method: "GET",
          protocolVersion,
          requireAuth: true,
        },
      );
    },
  };
}
