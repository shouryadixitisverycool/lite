// The web preview has no haptic engine. In development each call is announced,
// so a recording can show which buzz would play.
const say = (name: string) => (heft?: number) => {
  if (__DEV__ && typeof window !== "undefined")
    window.dispatchEvent(new CustomEvent("haptic", { detail: { name, heft } }));
};

export const Haptic = {
  tick: say("tick"),
  click: say("click"),
  plateOn: say("plateOn"),
  plateOff: say("plateOff"),
  rack: say("rack"),
  lift: say("lift"),
  drop: say("drop"),
  bell: say("bell"),
  ready: say("ready"),
  over: say("over"),
  stop: say("stop"),
  confirm: say("confirm"),
};
