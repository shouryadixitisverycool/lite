import { LIBRARY_EXERCISES, type LibraryExercise } from "../library/catalog.ts";
import type { Equipment } from "../library/taxonomy.ts";
import type { Uuid } from "../protocol/types.ts";
import type { HevyExerciseMapper } from "./types.ts";

/**
 * Curated, human-reviewable mapping from common Hevy exercise titles
 * (normalized via {@link normalizeTitle}) to exact exercise names in lite's
 * seeded library (`packages/core/library/exercises.json`).
 *
 * Keeping this table explicit ensures deterministic, stable IDs across
 * repeated imports (docs/sync/import.md) and bridges naming differences
 * between Hevy (e.g. `"Bench Press (Barbell)"`) and free-exercise-db (e.g.
 * `"Barbell Bench Press - Medium Grip"`).
 *
 * Stability note: once shipped, adding or changing an entry here changes which
 * exercise ID future imports resolve to (splitting history for users who
 * previously imported that title as a custom exercise). Only map confident
 * matches; leave ambiguous or variant-specific titles unmapped so the importer
 * creates a deterministic custom exercise.
 */
export const HEVY_CURATED_EXERCISE_MAP: Readonly<Record<string, string>> = {
  // Chest
  "bench press (barbell)": "Barbell Bench Press - Medium Grip",
  "incline bench press (barbell)": "Barbell Incline Bench Press - Medium Grip",
  "decline bench press (barbell)": "Decline Barbell Bench Press",
  "close grip bench press (barbell)": "Close-Grip Barbell Bench Press",
  "bench press (dumbbell)": "Dumbbell Bench Press",
  "incline bench press (dumbbell)": "Incline Dumbbell Press",
  "decline bench press (dumbbell)": "Decline Dumbbell Bench Press",
  "chest press (machine)": "Leverage Chest Press",
  "bench press (machine)": "Machine Bench Press",
  "incline chest press (machine)": "Leverage Incline Chest Press",
  "decline chest press (machine)": "Leverage Decline Chest Press",
  "bench press (smith machine)": "Smith Machine Bench Press",
  "incline bench press (smith machine)": "Smith Machine Incline Bench Press",
  "decline bench press (smith machine)": "Smith Machine Decline Press",
  "bench press close grip (smith machine)":
    "Smith Machine Close-Grip Bench Press",
  "chest press (cable)": "Cable Chest Press",
  "incline chest press (cable)": "Incline Cable Chest Press",
  "chest fly (dumbbell)": "Dumbbell Flyes",
  "incline chest fly (dumbbell)": "Incline Dumbbell Flyes",
  "decline chest fly (dumbbell)": "Decline Dumbbell Flyes",
  "chest fly (cable)": "Flat Bench Cable Flyes",
  "incline chest fly (cable)": "Incline Cable Flye",
  "cable fly crossovers": "Cable Crossover",
  "cable crossover": "Cable Crossover",
  "low cable fly crossovers": "Low Cable Crossover",
  "butterfly (pec deck)": "Butterfly",
  "chest fly (machine)": "Butterfly",
  "pec deck (machine)": "Butterfly",
  "push up": "Pushups",
  "push up (bodyweight)": "Pushups",
  "incline push up": "Incline Push-Up",
  "decline push up": "Decline Push-Up",
  "diamond push up": "Push-Ups - Close Triceps Position",
  "chest dip": "Dips - Chest Version",
  "chest dip (weighted)": "Dips - Chest Version",
  "dip (bodyweight)": "Dips - Triceps Version",
  "triceps dip": "Dips - Triceps Version",
  "triceps dip (weighted)": "Dips - Triceps Version",
  "seated dip machine": "Dip Machine",
  "bench dip": "Bench Dips",

  // Legs — quads, glutes, hamstrings, calves
  "squat (barbell)": "Barbell Squat",
  "front squat": "Front Squat (Clean Grip)",
  "front squat (barbell)": "Front Squat (Clean Grip)",
  "box squat (barbell)": "Box Squat",
  "hack squat (barbell)": "Barbell Hack Squat",
  "hack squat (machine)": "Hack Squat",
  "hack squat": "Hack Squat",
  "goblet squat": "Goblet Squat",
  "goblet squat (kettlebell)": "Goblet Squat",
  "squat (dumbbell)": "Dumbbell Squat",
  "squat (bodyweight)": "Bodyweight Squat",
  "squat (smith machine)": "Smith Machine Squat",
  "split squat (dumbbell)": "Split Squat with Dumbbells",
  "bulgarian split squat (dumbbell)": "Split Squat with Dumbbells",
  "zercher squat": "Zercher Squats",
  "pistol squat (kettlebell)": "Kettlebell Pistol Squat",
  "leg press (machine)": "Leg Press",
  "leg press": "Leg Press",
  "leg press horizontal (machine)": "Leg Press",
  "leg press (smith machine)": "Smith Machine Leg Press",
  "leg extension (machine)": "Leg Extensions",
  "leg extension": "Leg Extensions",
  "seated leg curl (machine)": "Seated Leg Curl",
  "lying leg curl (machine)": "Lying Leg Curls",
  "standing leg curl (machine)": "Standing Leg Curl",
  "lunge (barbell)": "Barbell Lunge",
  "walking lunge (barbell)": "Barbell Walking Lunge",
  "lunge (dumbbell)": "Dumbbell Lunges",
  "walking lunge (dumbbell)": "Dumbbell Lunges",
  "walking lunge (bodyweight)": "Bodyweight Walking Lunge",
  "walking lunge": "Bodyweight Walking Lunge",
  "step up (barbell)": "Barbell Step Ups",
  "step up (dumbbell)": "Dumbbell Step Ups",
  "hip thrust (barbell)": "Barbell Hip Thrust",
  "glute bridge (barbell)": "Barbell Glute Bridge",
  "single leg glute bridge": "Single Leg Glute Bridge",
  "glute kickback (bodyweight)": "Glute Kickback",
  "hip abduction (machine)": "Thigh Abductor",
  "hip adduction (machine)": "Thigh Adductor",
  "standing calf raise (machine)": "Standing Calf Raises",
  "seated calf raise": "Seated Calf Raise",
  "seated calf raise (machine)": "Seated Calf Raise",
  "standing calf raise (barbell)": "Standing Barbell Calf Raise",
  "standing calf raise (dumbbell)": "Standing Dumbbell Calf Raise",
  "seated calf raise (barbell)": "Barbell Seated Calf Raise",
  "calf raise (smith machine)": "Smith Machine Calf Raise",
  "calf press on leg press": "Calf Press On The Leg Press Machine",
  "calf press (machine)": "Calf Press On The Leg Press Machine",

  // Posterior chain & deadlifts
  "deadlift (barbell)": "Barbell Deadlift",
  "sumo deadlift (barbell)": "Sumo Deadlift",
  "sumo deadlift": "Sumo Deadlift",
  "romanian deadlift (barbell)": "Romanian Deadlift",
  "romanian deadlift (dumbbell)": "Stiff-Legged Dumbbell Deadlift",
  "straight leg deadlift (barbell)": "Stiff-Legged Barbell Deadlift",
  "stiff leg deadlift (barbell)": "Stiff-Legged Barbell Deadlift",
  "stiff leg deadlift (dumbbell)": "Stiff-Legged Dumbbell Deadlift",
  "deadlift (trap bar)": "Trap Bar Deadlift",
  "trap bar deadlift": "Trap Bar Deadlift",
  "deficit deadlift (barbell)": "Deficit Deadlift",
  "romanian deadlift (smith machine)": "Smith Machine Stiff-Legged Deadlift",
  "good morning (barbell)": "Good Morning",
  "reverse hyperextension": "Reverse Hyperextension",
  "glute ham raise": "Glute Ham Raise",

  // Back
  "pull up": "Pullups",
  "pull up (bodyweight)": "Pullups",
  "pull up (weighted)": "Weighted Pull Ups",
  "pull up (band)": "Band Assisted Pull-Up",
  "chin up": "Chin-Up",
  "chin up (bodyweight)": "Chin-Up",
  "muscle up": "Muscle Up",
  "lat pulldown (cable)": "Wide-Grip Lat Pulldown",
  "lat pulldown close grip (cable)": "Close-Grip Front Lat Pulldown",
  "reverse grip lat pulldown (cable)": "Underhand Cable Pulldowns",
  "single arm lat pulldown": "One Arm Lat Pulldown",
  "single arm lat pulldown (cable)": "One Arm Lat Pulldown",
  "straight arm lat pulldown (cable)": "Straight-Arm Pulldown",
  "bent over row (barbell)": "Bent Over Barbell Row",
  "reverse grip bent over row (barbell)": "Reverse Grip Bent-Over Rows",
  "dumbbell row": "One-Arm Dumbbell Row",
  "bent over row (dumbbell)": "Bent Over Two-Dumbbell Row",
  "chest supported incline row (dumbbell)": "Dumbbell Incline Row",
  "seated cable row v grip (cable)": "Seated Cable Rows",
  "seated cable row bar grip": "Seated Cable Rows",
  "seated row (cable)": "Seated Cable Rows",
  "seated cable row": "Seated Cable Rows",
  "single arm cable row": "Seated One-arm Cable Pulley Rows",
  "t bar row": "T-Bar Row with Handle",
  "t bar row (barbell)": "T-Bar Row with Handle",
  "chest supported t bar row": "Lying T-Bar Row",
  "iso lateral row (machine)": "Leverage Iso Row",
  "seated row (machine)": "Leverage Iso Row",
  "iso lateral high row (machine)": "Leverage High Row",
  "bent over row (smith machine)": "Smith Machine Bent Over Row",
  "inverted row": "Inverted Row",
  "kettlebell row": "One-Arm Kettlebell Row",
  "renegade row (kettlebell)": "Alternating Renegade Row",
  "pullover (dumbbell)": "Bent-Arm Dumbbell Pullover",
  "pullover (barbell)": "Bent-Arm Barbell Pullover",
  "shrug (barbell)": "Barbell Shrug",
  "shrug (dumbbell)": "Dumbbell Shrug",
  "shrug (cable)": "Cable Shrugs",
  "shrug (machine)": "Leverage Shrug",
  "behind the back shrug (smith machine)":
    "Smith Machine Behind the Back Shrug",

  // Shoulders
  "overhead press (barbell)": "Standing Military Press",
  "shoulder press (barbell)": "Barbell Shoulder Press",
  "seated overhead press (barbell)": "Seated Barbell Military Press",
  "seated shoulder press (barbell)": "Seated Barbell Military Press",
  "shoulder press (dumbbell)": "Dumbbell Shoulder Press",
  "seated shoulder press (dumbbell)": "Dumbbell Shoulder Press",
  "overhead press (dumbbell)": "Dumbbell Shoulder Press",
  "arnold press (dumbbell)": "Arnold Dumbbell Press",
  "shoulder press (cable)": "Cable Shoulder Press",
  "seated shoulder press (cable)": "Seated Cable Shoulder Press",
  "shoulder press (machine)": "Leverage Shoulder Press",
  "overhead press (smith machine)": "Smith Machine Overhead Shoulder Press",
  "shoulder press (smith machine)": "Smith Machine Overhead Shoulder Press",
  "overhead press (kettlebell)": "Two-Arm Kettlebell Military Press",
  "lateral raise (dumbbell)": "Side Lateral Raise",
  "seated lateral raise (dumbbell)": "Seated Side Lateral Raise",
  "lateral raise (cable)": "Cable Seated Lateral Raise",
  "lateral raise (band)": "Lateral Raise - With Bands",
  "front raise (dumbbell)": "Front Dumbbell Raise",
  "front raise (plate)": "Front Plate Raise",
  "front raise (cable)": "Front Cable Raise",
  "face pull": "Face Pull",
  "face pull (cable)": "Face Pull",
  "rear delt reverse fly (dumbbell)": "Reverse Flyes",
  "reverse fly (dumbbell)": "Reverse Flyes",
  "rear delt reverse fly (cable)": "Cable Rear Delt Fly",
  "reverse fly (cable)": "Cable Rear Delt Fly",
  "seated rear delt fly (dumbbell)": "Seated Bent-Over Rear Delt Raise",
  "upright row (barbell)": "Upright Barbell Row",
  "upright row (dumbbell)": "Standing Dumbbell Upright Row",
  "upright row (cable)": "Upright Cable Row",
  "upright row (smith machine)": "Smith Machine Upright Row",

  // Arms — biceps, triceps, forearms
  "bicep curl (barbell)": "Barbell Curl",
  "ez bar biceps curl": "EZ-Bar Curl",
  "bicep curl (ez bar)": "EZ-Bar Curl",
  "bicep curl (dumbbell)": "Dumbbell Bicep Curl",
  "hammer curl (dumbbell)": "Hammer Curls",
  "hammer curl (cable)": "Cable Hammer Curls - Rope Attachment",
  "incline bicep curl (dumbbell)": "Incline Dumbbell Curl",
  "concentration curl": "Concentration Curls",
  "concentration curl (dumbbell)": "Concentration Curls",
  "preacher curl (barbell)": "Preacher Curl",
  "preacher curl (dumbbell)": "Two-Arm Dumbbell Preacher Curl",
  "single arm preacher curl (dumbbell)": "One Arm Dumbbell Preacher Curl",
  "preacher curl (machine)": "Machine Preacher Curls",
  "preacher curl (cable)": "Cable Preacher Curl",
  "bicep curl (cable)": "Standing Biceps Cable Curl",
  "reverse curl (barbell)": "Reverse Barbell Curl",
  "reverse curl (cable)": "Reverse Cable Curl",
  "zottman curl (dumbbell)": "Zottman Curl",
  "spider curl (barbell)": "Spider Curl",
  "triceps pushdown": "Triceps Pushdown",
  "triceps pushdown (cable)": "Triceps Pushdown",
  "triceps rope pushdown": "Triceps Pushdown - Rope Attachment",
  "triceps pushdown v bar (cable)": "Triceps Pushdown - V-Bar Attachment",
  "reverse grip triceps pushdown (cable)": "Reverse Grip Triceps Pushdown",
  "skullcrusher (ez bar)": "EZ-Bar Skullcrusher",
  "skull crusher (ez bar)": "EZ-Bar Skullcrusher",
  "skullcrusher (barbell)": "Lying Triceps Press",
  "skullcrusher (dumbbell)": "Lying Dumbbell Tricep Extension",
  "overhead triceps extension (cable)": "Cable Rope Overhead Triceps Extension",
  "single arm triceps extension (cable)": "Cable One Arm Tricep Extension",
  "triceps kickback (dumbbell)": "Tricep Dumbbell Kickback",
  "seated triceps press (dumbbell)": "Seated Triceps Press",
  "wrist curl (barbell)": "Palms-Up Barbell Wrist Curl Over A Bench",
  "reverse wrist curl (barbell)": "Palms-Down Wrist Curl Over A Bench",
  "wrist curl (dumbbell)": "Palms-Up Dumbbell Wrist Curl Over A Bench",

  // Core
  plank: "Plank",
  "side plank": "Side Bridge",
  crunch: "Crunches",
  "crunch (bodyweight)": "Crunches",
  "cable crunch": "Cable Crunch",
  "crunch (cable)": "Cable Crunch",
  "crunch (machine)": "Ab Crunch Machine",
  "decline crunch": "Decline Crunch",
  "sit up": "Sit-Up",
  "sit up (bodyweight)": "Sit-Up",
  "hanging leg raise": "Hanging Leg Raise",
  "lying leg raise": "Flat Bench Lying Leg Raise",
  "russian twist": "Russian Twist",
  "russian twist (bodyweight)": "Russian Twist",
  "russian twist (cable)": "Cable Russian Twists",
  "ab wheel": "Ab Roller",
  "ab roller": "Ab Roller",
  "bicycle crunch": "Air Bike",
  "mountain climber": "Mountain Climbers",
  "dead bug": "Dead Bug",
  "cable twist (up to down)": "Standing Cable Wood Chop",
  "wood chop (cable)": "Standing Cable Wood Chop",
  "pallof press": "Pallof Press",

  // Kettlebell, Olympic & conditioning
  "one arm kettlebell swing": "One-Arm Kettlebell Swings",
  "single arm kettlebell swing": "One-Arm Kettlebell Swings",
  "farmers walk": "Farmer's Walk",
  "power clean": "Power Clean",
  "hang clean": "Hang Clean",
  "clean and jerk": "Clean and Jerk",
  snatch: "Snatch",
  running: "Running, Outdoor",
  treadmill: "Running, Treadmill",
  walking: "Walking, Outdoor",
  "walking (treadmill)": "Walking, Treadmill",
  cycling: "Bicycling",
  spinning: "Bicycling, Stationary",
  "stationary bike": "Bicycling, Stationary",
  "rowing machine": "Rowing, Stationary",
  "elliptical trainer": "Elliptical Trainer",
  stairmaster: "Stairmaster",
  "jump rope": "Rope Jumping",
};

const PARENTHETICAL_EQUIPMENT: ReadonlyMap<string, Equipment> = new Map([
  ["barbell", "barbell"],
  ["dumbbell", "dumbbell"],
  ["cable", "cable"],
  ["machine", "machine"],
  ["smith machine", "machine"],
  ["kettlebell", "kettlebell"],
  ["bodyweight", "bodyweight"],
  ["ez bar", "ez_bar"],
  ["band", "bands"],
  ["bands", "bands"],
  ["resistance band", "bands"],
  ["medicine ball", "medicine_ball"],
  ["exercise ball", "exercise_ball"],
  ["stability ball", "exercise_ball"],
  ["foam roller", "foam_roll"],
]);

const EQUIPMENT_WORDS: ReadonlyMap<Equipment, readonly string[]> = new Map([
  ["barbell", ["barbell"]],
  ["dumbbell", ["dumbbell", "dumbbells", "db"]],
  ["cable", ["cable"]],
  ["machine", ["machine"]],
  ["kettlebell", ["kettlebell", "kettlebells", "kb"]],
  ["bodyweight", ["bodyweight"]],
  ["ez_bar", ["ez bar", "ez"]],
  ["bands", ["band", "bands"]],
  ["medicine_ball", ["medicine ball"]],
  ["exercise_ball", ["exercise ball"]],
  ["foam_roll", ["foam roller", "smr"]],
]);

/**
 * Normalizes punctuation, case, and whitespace while keeping parenthetical
 * groups intact (used for curated table keys).
 */
function normalizeCuratedKey(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replaceAll("'", "")
    .replaceAll("\u2019", "")
    .replace(/[-–—/,]+/g, " ")
    .replace(/\(\s+/g, "(")
    .replace(/\s+\)/g, ")")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Normalizes a plain exercise name (without parenthetical equipment) into a
 * canonical token string suitable for O(1) exact matching.
 */
function normalizeBaseName(raw: string): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replaceAll("'", "")
    .replaceAll("\u2019", "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
  if (cleaned === "") return "";
  return cleaned.split(" ").map(singularizeToken).join(" ");
}

function singularizeToken(token: string): string {
  if (token === "flyes" || token === "flies") return "fly";
  if (token === "crunches") return "crunch";
  if (token === "presses") return "press";
  if (token === "raises") return "raise";
  if (token === "pushups") return "pushup";
  if (token === "pullups") return "pullup";
  if (token === "situps") return "situp";
  if (token === "chinups") return "chinup";
  if (token === "biceps") return "bicep";
  if (token === "triceps") return "tricep";
  if (token.length > 4 && token.endsWith("s") && !token.endsWith("ss")) {
    return token.slice(0, -1);
  }
  return token;
}

function stripEquipmentTokens(base: string, equipment: Equipment): string {
  const words = EQUIPMENT_WORDS.get(equipment);
  if (!words) return base;
  let result = ` ${base} `;
  for (const w of words) {
    result = result.replaceAll(` ${w} `, " ");
  }
  return result.trim().replace(/\s+/g, " ");
}

const TRAILING_PAREN_RE = /^(.*?)\s*\(([^()]+)\)\s*$/;

function parseHevyTitle(raw: string): {
  baseRaw: string;
  parenRaw: string | null;
  equipment: Equipment | null;
  isSmithMachine: boolean;
} {
  const trimmed = raw.trim();
  const match = TRAILING_PAREN_RE.exec(trimmed);
  if (!match) {
    return {
      baseRaw: trimmed,
      parenRaw: null,
      equipment: null,
      isSmithMachine: false,
    };
  }
  const baseRaw = (match[1] as string).trim();
  const parenRaw = normalizeBaseName(match[2] as string);
  const equipment = PARENTHETICAL_EQUIPMENT.get(parenRaw) ?? null;
  return {
    baseRaw,
    parenRaw,
    equipment,
    isSmithMachine: parenRaw === "smith machine",
  };
}

function setUnique(map: Map<string, Uuid | null>, key: string, id: Uuid): void {
  if (key === "") return;
  const prev = map.get(key);
  if (prev === undefined) {
    map.set(key, id);
  } else if (prev !== id) {
    // Ambiguous collision between two distinct library exercises: refuse to
    // guess automatically so unmatched titles become custom exercises instead
    // of silently mapping to the wrong movement.
    map.set(key, null);
  }
}

interface MapperIndex {
  curated: Map<string, Uuid>;
  byExactName: Map<string, Uuid | null>;
  byBaseAndEquipment: Map<string, Uuid | null>;
  bySmithBase: Map<string, Uuid | null>;
}

function buildMapperIndex(exercises: readonly LibraryExercise[]): MapperIndex {
  const idByExactLibraryName = new Map<string, Uuid>();
  const byExactName = new Map<string, Uuid | null>();
  const byBaseAndEquipment = new Map<string, Uuid | null>();
  const bySmithBase = new Map<string, Uuid | null>();

  for (const ex of exercises) {
    idByExactLibraryName.set(ex.name, ex.id);

    const normFull = normalizeBaseName(ex.name);
    setUnique(byExactName, normFull, ex.id);

    if (ex.equipment !== null) {
      setUnique(byBaseAndEquipment, `${normFull}\0${ex.equipment}`, ex.id);
      const stripped = stripEquipmentTokens(normFull, ex.equipment);
      if (stripped !== "" && stripped !== normFull) {
        setUnique(byBaseAndEquipment, `${stripped}\0${ex.equipment}`, ex.id);
      }
    }

    if (normFull.startsWith("smith machine ")) {
      const smithBase = normFull.slice("smith machine ".length).trim();
      setUnique(bySmithBase, smithBase, ex.id);
    }
  }

  const curated = new Map<string, Uuid>();
  for (const [hevyKey, libraryName] of Object.entries(
    HEVY_CURATED_EXERCISE_MAP,
  )) {
    const id = idByExactLibraryName.get(libraryName);
    if (id !== undefined) {
      curated.set(normalizeCuratedKey(hevyKey), id);
    }
  }

  return { curated, byExactName, byBaseAndEquipment, bySmithBase };
}

let defaultIndexCache: MapperIndex | null = null;

function getDefaultIndex(): MapperIndex {
  if (defaultIndexCache === null) {
    defaultIndexCache = buildMapperIndex(LIBRARY_EXERCISES);
  }
  return defaultIndexCache;
}

/**
 * Builds a pure, deterministic, O(1) {@link HevyExerciseMapper} that maps Hevy
 * `exercise_title` strings (including parenthetical equipment variants such as
 * `"Bench Press (Barbell)"`, `"Lat Pulldown (Cable)"`, and
 * `"Romanian Deadlift (Dumbbell)"`) to matching IDs in `@lite/core`'s seeded
 * exercise library.
 *
 * Returns `null` whenever no confident match exists so the importer creates a
 * deterministic custom exercise instead of guessing.
 */
export function createHevyLibraryMapper(
  exercises?: readonly LibraryExercise[],
): HevyExerciseMapper {
  const index =
    exercises === undefined ? getDefaultIndex() : buildMapperIndex(exercises);

  return (exerciseTitle: string): Uuid | null => {
    const curatedKey = normalizeCuratedKey(exerciseTitle);
    if (curatedKey === "") return null;

    const curatedHit = index.curated.get(curatedKey);
    if (curatedHit !== undefined) return curatedHit;

    const parsed = parseHevyTitle(exerciseTitle);
    const normBase = normalizeBaseName(parsed.baseRaw);
    if (normBase === "") return null;

    // When Hevy specifies a parenthetical equipment tag, only accept matches
    // with compatible equipment so e.g. `"Bench Press (Kettlebell)"` never
    // silently maps to Barbell Bench Press.
    if (parsed.isSmithMachine) {
      return index.bySmithBase.get(normBase) ?? null;
    }

    if (parsed.equipment !== null) {
      const direct = index.byBaseAndEquipment.get(
        `${normBase}\0${parsed.equipment}`,
      );
      if (direct !== undefined) return direct;
      const stripped = stripEquipmentTokens(normBase, parsed.equipment);
      if (stripped !== normBase) {
        return (
          index.byBaseAndEquipment.get(`${stripped}\0${parsed.equipment}`) ??
          null
        );
      }
      return null;
    }

    // If there was an unrecognized parenthetical (e.g. "(Custom Rig)"), check
    // exact full-name match only.
    if (parsed.parenRaw !== null) {
      const normFull = normalizeBaseName(exerciseTitle);
      return index.byExactName.get(normFull) ?? null;
    }

    return index.byExactName.get(normBase) ?? null;
  };
}
