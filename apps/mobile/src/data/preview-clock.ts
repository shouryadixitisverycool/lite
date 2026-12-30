/**
 * Optional fixed clock for reproducible web preview screenshots and recordings:
 * `?now=2026-12-27T12:00:00Z` or `?now=1798372800000`.
 * Pure module so Vitest runs it directly in Node.
 */
export function parsePreviewNow(
  search: string,
  fallbackMs = Date.now(),
): number {
  const raw = new URLSearchParams(search).get("now")?.trim();
  if (!raw) return fallbackMs;
  if (/^-?\d+$/.test(raw)) {
    const ms = Number(raw);
    return Number.isFinite(ms) ? ms : fallbackMs;
  }
  const parsed = Date.parse(raw);
  return Number.isFinite(parsed) ? parsed : fallbackMs;
}
