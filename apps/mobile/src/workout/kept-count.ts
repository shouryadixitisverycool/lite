import { notify } from "@/settings/confirm";

/** The running workout has sets of these logged with the old count, which holds for the whole exercise. */
export const sayKeptCount = (names: readonly string[]) =>
  notify(
    "This workout keeps its count",
    names.length === 1
      ? `${names[0]} already has logged sets, so its volume counts as before in this workout. You can correct it in History when you're done.`
      : `${names.join(" and ")} already have logged sets, so their volume counts as before in this workout. You can correct it in History when you're done.`,
  );
