import type { Experiment } from "../../experiment";

export default {
  title: "Sample",
  route: "index",
  about: { A: "The week in one line", B: "The week as a big number" },
  switches: { tone: ["plain", "warm"] },
} satisfies Experiment;
