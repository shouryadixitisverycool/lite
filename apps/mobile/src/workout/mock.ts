// Mock-up only: picks what the preview shows from its address, so each
// screenshot can be taken again. This goes when the layout is chosen.

function param(name: string): string | null {
  if (typeof window === "undefined" || !window.location?.search) return null;
  return new URLSearchParams(window.location.search).get(name);
}

/** `beside` keeps the figure next to the weight. `turns` gives it the whole area while you rest. */
export const STAGE_LAYOUT: "beside" | "turns" =
  param("stage") === "turns" ? "turns" : "beside";
