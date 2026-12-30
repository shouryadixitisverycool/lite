import type { Experiment } from "../../experiment";

export default {
  title: "Sample",
  whatsNew: "How to write an experiment",
  route: "index",
  about: { A: "The week in one line", B: "The week as a big number" },
  switches: { tone: ["plain", "warm"] },
} satisfies Experiment;
