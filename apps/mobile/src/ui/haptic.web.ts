// A browser has no haptic engine, so the preview stays quiet. In development each
// word goes to window.__haptics, so a recording can show what would play when.
const say = (word: string) => () => {
  if (!__DEV__) return;
  const w = globalThis as { __haptics?: { word: string; at: number }[] };
  w.__haptics ??= [];
  w.__haptics.push({ word, at: Date.now() });
};

export const Haptic = {
  tick: say("tick"),
  click: say("click"),
  confirm: say("confirm"),
  log: say("log"),
  undo: say("undo"),
  success: say("success"),
  slap: say("slap"),
  touch: say("touch"),
  arrive: say("arrive"),
  turn: say("turn"),
  phase: say("phase"),
  refuse: say("refuse"),
};
