import type { Experiment } from "../../experiment";

export default {
  title: "Settings",
  whatsNew: "What you change is big, the rest is a tap away",
  route: "settings/index",
  path: "/settings",
  about: {
    A: "Rest and looks on top, four rows below",
    B: "Tiles that show what's set",
    C: "Three tabs, everything in place",
  },
  switches: { state: ["usual", "trouble"] },
} satisfies Experiment;
