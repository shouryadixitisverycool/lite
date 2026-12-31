import type { Experiment } from "../../experiment";

export default {
  title: "Folder menu",
  whatsNew:
    "Rename and delete beside the folder. New folder works the same way",
  picked: true,
  route: "routines/index",
  opens: "More for Push, pull, legs folder",
  opensAll: true,
  about: { A: "Rename in place" },
} satisfies Experiment;
