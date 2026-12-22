// What a hue means. Every block takes its colour from the muscle group it
// trains, at every zoom, so a year that skips legs shows it. Pure, so vitest
// runs it in Node.
export type MuscleGroup =
  "legs" | "back" | "chest" | "shoulders" | "arms" | "core" | "other";

const GROUP_OF: Record<string, MuscleGroup> = {
  quadriceps: "legs",
  hamstrings: "legs",
  glutes: "legs",
  calves: "legs",
  adductors: "legs",
  abductors: "legs",
  lats: "back",
  middle_back: "back",
  lower_back: "back",
  traps: "back",
  chest: "chest",
  shoulders: "shoulders",
  neck: "shoulders",
  biceps: "arms",
  triceps: "arms",
  forearms: "arms",
  abdominals: "core",
};

export const GROUPS: readonly MuscleGroup[] = [
  "legs",
  "back",
  "chest",
  "shoulders",
  "arms",
  "core",
  "other",
];

/** The group of an exercise's first primary muscle. Unknown or missing muscles are "other". */
export function muscleGroup(
  primaryMuscles: readonly string[] | null | undefined,
): MuscleGroup {
  const first = primaryMuscles?.[0];
  if (!first) return "other";
  return GROUP_OF[first.toLowerCase().replace(/[\s-]+/g, "_")] ?? "other";
}

export interface Hue {
  /** The face toward you. */
  front: string;
  /** Lit from above. */
  top: string;
  /** In shade. */
  side: string;
}

// Flat sign-paint colours. The same in both modes, so a colour you learned at
// noon still means legs at night. All carry the dark ink at 4.5:1 or better.
export const HUES: Record<MuscleGroup, Hue> = {
  legs: { front: "#58B368", top: "#84CB8F", side: "#3B8E4C" },
  back: { front: "#5FA3E0", top: "#8DC0EC", side: "#3D7DB8" },
  chest: { front: "#F58B4C", top: "#FBAF80", side: "#CC6629" },
  shoulders: { front: "#F4C23D", top: "#FAD877", side: "#CB9A1B" },
  arms: { front: "#4FC0BD", top: "#83D6D3", side: "#2E9592" },
  core: { front: "#E58AA8", top: "#F1B0C5", side: "#BF6283" },
  other: { front: "#A3B4BC", top: "#C2CED4", side: "#7E929C" },
};

/** Text on any block face. */
export const BLOCK_INK = "#13232C";
