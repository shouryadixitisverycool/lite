import { describe, expect, it } from "vitest";
import { parsePreviewNow } from "./preview-clock";

describe("parsePreviewNow", () => {
  const fallback = 1_700_000_000_000;

  it("falls back when ?now is missing or blank", () => {
    expect(parsePreviewNow("", fallback)).toBe(fallback);
    expect(parsePreviewNow("?preview=1&now=", fallback)).toBe(fallback);
  });

  it("parses epoch millisecond timestamps", () => {
    expect(parsePreviewNow("?preview=1&now=1798372800000", fallback)).toBe(
      1_798_372_800_000,
    );
  });

  it("parses ISO-8601 timestamps", () => {
    expect(
      parsePreviewNow("?now=2026-12-27T12:00:00Z&lift=squat", fallback),
    ).toBe(Date.parse("2026-12-27T12:00:00Z"));
  });

  it("falls back on invalid values", () => {
    expect(parsePreviewNow("?now=not-a-date", fallback)).toBe(fallback);
  });
});
