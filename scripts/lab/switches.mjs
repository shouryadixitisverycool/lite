// Every switch of the lab: its URL name, its label and its values as `[value, label]`. The first value is the default.
// The app side reads the same names in apps/mobile/lab/state.ts.
export const SWITCHES = {
  data: {
    label: "Your day",
    values: [
      ["one", "One routine planned"],
      ["two", "Two planned"],
      ["rest", "Rest day"],
      ["done", "Today's done"],
      ["running", "Workout running"],
      ["new", "New user"],
      ["lots", "Lots of history"],
    ],
  },
  scheme: {
    label: "Mode",
    values: [
      ["light", "Light"],
      ["dark", "Dark"],
    ],
  },
  theme: {
    label: "Theme",
    values: [
      ["lite", "Lite"],
      ["grove", "Grove"],
      ["ocean", "Ocean"],
      ["ember", "Ember"],
      ["iris", "Iris"],
    ],
  },
  text: {
    label: "Text size",
    values: [
      ["1", "1x"],
      ["1.3", "1.3x"],
      ["2", "2x"],
    ],
  },
  nav: {
    label: "Bottom bar",
    values: [
      ["one-ui", "One UI"],
      ["material", "Material"],
    ],
  },
  w: {
    label: "Width",
    values: [
      ["fit", "This screen"],
      ["320", "320"],
      ["360", "360"],
      ["412", "412"],
    ],
  },
};
export const DEFAULT_NOW = "2026-12-30T17:40";
