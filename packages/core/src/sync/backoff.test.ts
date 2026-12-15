import { describe, expect, it } from "vitest";
import {
  computeBackoffDelayMs,
  HTTP_BACKOFF_BASE_MS,
  HTTP_BACKOFF_MAX_MS,
  LIVE_BACKOFF_BASE_MS,
  LIVE_BACKOFF_MAX_MS,
  parseRetryAfterMs,
} from "../index.ts";

describe("computeBackoffDelayMs", () => {
  it("computes full-jitter exponential backoff up to the 300s HTTP cap", () => {
    expect(
      computeBackoffDelayMs(
        0,
        HTTP_BACKOFF_BASE_MS,
        HTTP_BACKOFF_MAX_MS,
        () => 0,
      ),
    ).toBe(0);
    expect(
      computeBackoffDelayMs(
        0,
        HTTP_BACKOFF_BASE_MS,
        HTTP_BACKOFF_MAX_MS,
        () => 1,
      ),
    ).toBe(1_000);
    expect(
      computeBackoffDelayMs(
        3,
        HTTP_BACKOFF_BASE_MS,
        HTTP_BACKOFF_MAX_MS,
        () => 0.5,
      ),
    ).toBe(4_000);
    expect(
      computeBackoffDelayMs(
        9,
        HTTP_BACKOFF_BASE_MS,
        HTTP_BACKOFF_MAX_MS,
        () => 1,
      ),
    ).toBe(300_000);
    expect(
      computeBackoffDelayMs(
        50,
        HTTP_BACKOFF_BASE_MS,
        HTTP_BACKOFF_MAX_MS,
        () => 1,
      ),
    ).toBe(300_000);
  });

  it("caps WebSocket backoff at 60s and clamps negative attempts", () => {
    expect(
      computeBackoffDelayMs(
        -3,
        LIVE_BACKOFF_BASE_MS,
        LIVE_BACKOFF_MAX_MS,
        () => 1,
      ),
    ).toBe(1_000);
    expect(
      computeBackoffDelayMs(
        6,
        LIVE_BACKOFF_BASE_MS,
        LIVE_BACKOFF_MAX_MS,
        () => 1,
      ),
    ).toBe(60_000);
  });
});

describe("parseRetryAfterMs", () => {
  const now = Date.parse("2026-12-15T10:00:00.000Z");

  it("parses integer delta-seconds", () => {
    expect(parseRetryAfterMs("0", now)).toBe(0);
    expect(parseRetryAfterMs("45", now)).toBe(45_000);
    expect(parseRetryAfterMs("  120  ", now)).toBe(120_000);
  });

  it("parses HTTP-date values relative to now", () => {
    expect(parseRetryAfterMs("Tue, 15 Dec 2026 10:01:30 GMT", now)).toBe(
      90_000,
    );
    // Past date clamps to 0.
    expect(parseRetryAfterMs("Tue, 15 Dec 2026 09:59:00 GMT", now)).toBe(0);
  });

  it("returns null for missing or invalid values", () => {
    expect(parseRetryAfterMs(null, now)).toBeNull();
    expect(parseRetryAfterMs(undefined, now)).toBeNull();
    expect(parseRetryAfterMs("", now)).toBeNull();
    expect(parseRetryAfterMs("-5", now)).toBeNull();
    expect(parseRetryAfterMs("not-a-date", now)).toBeNull();
  });
});
