import {
  CLIENT_REQUEST_TIMEOUT_MS,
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
}

export interface NetworkErrorResult {
  ok: false;
  kind: "network";
  message: string;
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

export interface FetchResponseLike {
  status: number;
  headers: FetchHeadersLike;
  text(): Promise<string>;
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

interface GlobalTimerLike {
  setTimeout?: (cb: () => void, ms: number) => unknown;
  clearTimeout?: (handle: unknown) => void;
  AbortController?: new () => AbortControllerLike;
  fetch?: FetchLike;
}

export interface FetchSyncTransportOptions {
  baseUrl: string;
  getToken: () => string | null | Promise<string | null>;
  fetch?: FetchLike;
  timeoutMs?: number;
  now?: () => number;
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
  const timeoutMs = options.timeoutMs ?? CLIENT_REQUEST_TIMEOUT_MS;
  const now = options.now ?? (() => Date.now());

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
    let timer: unknown;
    let timedOut = false;

    if (controller && timeoutMs > 0 && typeof g.setTimeout === "function") {
      timer = g.setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, timeoutMs);
    }

    try {
      const fetchFn = resolveFetch();
      const response = await fetchFn(`${baseUrl}${path}`, {
        method: init.method,
        headers,
        ...(init.body !== undefined ? { body: init.body } : {}),
        ...(controller ? { signal: controller.signal } : {}),
      });

      const text = await response.text();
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
      return {
        ok: false,
        kind: "network",
        message: timedOut
          ? `Request timed out after ${timeoutMs}ms`
          : error instanceof Error
            ? error.message
            : "Network request failed",
        cause: error,
      };
    } finally {
      if (timer !== undefined && typeof g.clearTimeout === "function") {
        g.clearTimeout(timer);
      }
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
