/**
 * Exponential backoff with full jitter and HTTP Retry-After parsing.
 * Spec: wait a random time in [0, min(maxMs, baseMs * 2^attempt)].
 */
export function computeBackoffDelayMs(
  attempt: number,
  baseMs: number,
  maxMs: number,
  random: () => number = Math.random,
): number {
  const safeAttempt = Math.max(0, Math.min(Math.floor(attempt), 30));
  const ceiling = Math.min(maxMs, baseMs * 2 ** safeAttempt);
  const raw = random();
  const clamped = Number.isFinite(raw) ? Math.max(0, Math.min(1, raw)) : 0;
  return Math.floor(clamped * ceiling);
}

/**
 * Parses an HTTP Retry-After header (delta-seconds or HTTP-date) into milliseconds.
 * Returns null if the header is missing or unparseable.
 */
export function parseRetryAfterMs(
  headerValue: string | null | undefined,
  nowMs: number = Date.now(),
): number | null {
  if (!headerValue) {
    return null;
  }
  const trimmed = headerValue.trim();
  if (trimmed.length === 0) {
    return null;
  }
  if (/^\d+$/.test(trimmed)) {
    const seconds = Number.parseInt(trimmed, 10);
    if (Number.isSafeInteger(seconds) && seconds >= 0) {
      return seconds * 1000;
    }
    return null;
  }
  // Reject bare signed or fractional numbers that V8's Date.parse would accept.
  if (/^[+-]?\d+(\.\d+)?$/.test(trimmed)) {
    return null;
  }
  const parsedDateMs = Date.parse(trimmed);
  if (Number.isNaN(parsedDateMs)) {
    return null;
  }
  return Math.max(0, parsedDateMs - nowMs);
}
