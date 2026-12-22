// The web preview has no haptic engine. In development each call is also
// written to `window.__haptics`, so a recording can show what a phone would play.
type Name =
  | "tick"
  | "click"
  | "confirm"
  | "success"
  | "phase"
  | "lift"
  | "land"
  | "toss"
  | "zoomIn"
  | "zoomOut"
  | "wall"
  | "charge"
  | "crumble";

const log = (name: Name) => () => {
  if (!__DEV__ || typeof window === "undefined") return;
  const w = window as unknown as { __haptics?: { name: Name; at: number }[] };
  w.__haptics ??= [];
  w.__haptics.push({ name, at: Date.now() });
};

export const Haptic = {
  tick: log("tick"),
  click: log("click"),
  confirm: log("confirm"),
  success: log("success"),
  phase: log("phase"),
  lift: log("lift"),
  land: log("land"),
  toss: log("toss"),
  zoomIn: log("zoomIn"),
  zoomOut: log("zoomOut"),
  wall: log("wall"),
  charge: log("charge") as (t: number) => void,
  crumble: log("crumble"),
};
