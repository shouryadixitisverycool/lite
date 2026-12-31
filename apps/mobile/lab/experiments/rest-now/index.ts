import type { Experiment } from "../../experiment";

export default {
  title: "Change a running rest",
  whatsNew: "What you get when you tap the time while you rest",
  picked: true,
  route: "workout",
  opens: ["Rest 2 minutes", "Resting "],
  opensAll: true,
  about: { A: "Three times, one tap", B: "Any time, on the dial" },
} satisfies Experiment;
