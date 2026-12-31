import type { Experiment } from "../../experiment";

export default {
  title: "Picking reps",
  whatsNew: "Drag to set the reps",
  route: "workout",
  about: {
    A: "Pull to a side and hold. It speeds up, and springs back",
    B: "Pull as far as you want to go. Pull back to undo",
  },
  switches: { weight: ["3D", "flat"] },
} satisfies Experiment;
