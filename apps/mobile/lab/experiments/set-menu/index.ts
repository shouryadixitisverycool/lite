import type { Experiment } from "../../experiment";

export default {
  title: "Set menu",
  whatsNew: "Change the type, add a drop or delete the set",
  picked: true,
  route: "workout",
  opens: "Set 2, ",
  opensAll: true,
  about: { A: "Small, beside the set", B: "Bigger, says what each type is" },
} satisfies Experiment;
