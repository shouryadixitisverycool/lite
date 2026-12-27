#!/usr/bin/env node
/**
 * Generates `packages/core/library/exercises.json` from a pinned commit of
 * `yuhonas/free-exercise-db` (Unlicense, public domain — data only, no images).
 * Caches the pinned JSON under $EXERCISE_LIBRARY_CACHE (or
 * $XDG_CACHE_HOME/lite-exercise-library) and verifies its SHA256.
 *
 * Usage:
 *   node scripts/build-exercise-library.mjs
 *   node scripts/build-exercise-library.mjs --input /path/to/free-exercise-db.json
 *   node scripts/build-exercise-library.mjs --check [--input /path/to/free-exercise-db.json]
 */
import { createHash, randomBytes } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { libraryExerciseId } from "../packages/core/src/protocol/ids.ts";

export const FREE_EXERCISE_DB_REPO = "yuhonas/free-exercise-db";
export const FREE_EXERCISE_DB_COMMIT =
  "a304abf2afcf2d2e89db658431f2a1ae52b5ebf1";
export const FREE_EXERCISE_DB_SHA256 =
  "92bc8e1dc8f083023edfdf3e10eae7e829e9f64d3d3631d7d268b438b38dc248";
export const FREE_EXERCISE_DB_URL = `https://raw.githubusercontent.com/${FREE_EXERCISE_DB_REPO}/${FREE_EXERCISE_DB_COMMIT}/dist/exercises.json`;
export const LIBRARY_VERSION = 2;

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, "..");
const OUTPUT_PATH = resolve(REPO_ROOT, "packages/core/library/exercises.json");

/**
 * The 8 seed IDs already referenced by `apps/mobile/src/workout/exercises.ts`.
 * Every generated library must preserve these IDs and their deterministic UUIDs.
 */
const REQUIRED_SOURCE_IDS = [
  "Barbell_Squat",
  "Barbell_Bench_Press_-_Medium_Grip",
  "Barbell_Deadlift",
  "Standing_Military_Press",
  "Bent_Over_Barbell_Row",
  "Pullups",
  "Dumbbell_Bicep_Curl",
  "Leg_Press",
];

/**
 * Upstream `free-exercise-db` source IDs to mark `"hidden": true` in
 * `packages/core/library/exercises.json`. Never remove entries from the
 * catalog — add their source ID here, bump `LIBRARY_VERSION`, and regenerate.
 */
export const HIDDEN_SOURCE_IDS = new Set([]);

/**
 * Upstream source IDs whose logged weight and reps are per side, so volume
 * counts them twice (`"sides": 2`). Classified by reading each exercise's
 * instructions, because names mislead: `Incline_Bench_Pull` is filed under
 * barbell and uses two dumbbells, `Seated_Triceps_Press` is one dumbbell in
 * both hands.
 *
 * On the list: a weight in each hand, a cable in each hand, or one arm or leg
 * lifting its own load before the other takes a turn. Never 4, so dumbbell
 * lunges are here once.
 *
 * Left off: one weight held in both hands, and any bar, machine or single cable
 * moved with both arms or both legs, barbell lunges and split squats included.
 * Also left off as unclear: lifts where the torso or the whole body does the
 * work around one weight (side bends, bent presses, single-kettlebell
 * windmills, Turkish get-ups, one-arm overhead squats, the one-arm side
 * deadlift), and seated cable presses that don't say whether the handles share
 * a stack.
 *
 * `Iron_Cross` has no instructions upstream. It is here because the usual lift
 * holds a dumbbell in each hand.
 *
 * After a change, bump `LIBRARY_VERSION` and regenerate.
 */
export const TWO_SIDED_SOURCE_IDS = new Set([
  // Dumbbells
  "Alternate_Hammer_Curl",
  "Alternate_Incline_Dumbbell_Curl",
  "Alternating_Deltoid_Raise",
  "Arnold_Dumbbell_Press",
  "Around_The_Worlds",
  "Bent_Over_Dumbbell_Rear_Delt_Raise_With_Head_On_Bench",
  "Bent_Over_Two-Dumbbell_Row",
  "Bent_Over_Two-Dumbbell_Row_With_Palms_In",
  "Concentration_Curls",
  "Cross_Body_Hammer_Curl",
  "Cuban_Press",
  "Decline_Dumbbell_Bench_Press",
  "Decline_Dumbbell_Flyes",
  "Decline_Dumbbell_Triceps_Extension",
  "Dumbbell_Alternate_Bicep_Curl",
  "Dumbbell_Bench_Press",
  "Dumbbell_Bench_Press_with_Neutral_Grip",
  "Dumbbell_Bicep_Curl",
  "Dumbbell_Clean",
  "Dumbbell_Floor_Press",
  "Dumbbell_Flyes",
  "Dumbbell_Incline_Row",
  "Dumbbell_Incline_Shoulder_Raise",
  "Dumbbell_Lunges",
  "Dumbbell_Lying_One-Arm_Rear_Lateral_Raise",
  "Dumbbell_Lying_Pronation",
  "Dumbbell_Lying_Rear_Lateral_Raise",
  "Dumbbell_Lying_Supination",
  "Dumbbell_One-Arm_Shoulder_Press",
  "Dumbbell_One-Arm_Triceps_Extension",
  "Dumbbell_One-Arm_Upright_Row",
  "Dumbbell_Prone_Incline_Curl",
  "Dumbbell_Raise",
  "Dumbbell_Rear_Lunge",
  "Dumbbell_Scaption",
  "Dumbbell_Seated_One-Leg_Calf_Raise",
  "Dumbbell_Shoulder_Press",
  "Dumbbell_Shrug",
  "Dumbbell_Squat",
  "Dumbbell_Squat_To_A_Bench",
  "Dumbbell_Step_Ups",
  "Dumbbell_Tricep_Extension_-Pronated_Grip",
  "External_Rotation",
  "Flexor_Incline_Dumbbell_Curls",
  "Front_Dumbbell_Raise",
  "Front_Incline_Dumbbell_Raise",
  "Front_Two-Dumbbell_Raise",
  "Hammer_Curls",
  "Hammer_Grip_Incline_DB_Bench_Press",
  "Incline_Dumbbell_Bench_With_Palms_Facing_In",
  "Incline_Dumbbell_Curl",
  "Incline_Dumbbell_Flyes",
  "Incline_Dumbbell_Flyes_-_With_A_Twist",
  "Incline_Dumbbell_Press",
  "Incline_Hammer_Curls",
  "Incline_Inner_Biceps_Curl",
  "Iron_Cross",
  "Lying_Dumbbell_Tricep_Extension",
  "Lying_One-Arm_Lateral_Raise",
  "Lying_Rear_Delt_Raise",
  "Lying_Supine_Dumbbell_Curl",
  "Middle_Back_Shrug",
  "One-Arm_Dumbbell_Row",
  "One-Arm_Flat_Bench_Dumbbell_Flye",
  "One-Arm_Incline_Lateral_Raise",
  "One-Arm_Side_Laterals",
  "One_Arm_Dumbbell_Bench_Press",
  "One_Arm_Dumbbell_Preacher_Curl",
  "One_Arm_Pronated_Dumbbell_Triceps_Extension",
  "One_Arm_Supinated_Dumbbell_Triceps_Extension",
  "Palms-Down_Dumbbell_Wrist_Curl_Over_A_Bench",
  "Palms-Up_Dumbbell_Wrist_Curl_Over_A_Bench",
  "Power_Partials",
  "Preacher_Hammer_Dumbbell_Curl",
  "Reverse_Flyes",
  "Reverse_Flyes_With_External_Rotation",
  "Seated_Bent-Over_One-Arm_Dumbbell_Triceps_Extension",
  "Seated_Bent-Over_Rear_Delt_Raise",
  "Seated_Bent-Over_Two-Arm_Dumbbell_Triceps_Extension",
  "Seated_Dumbbell_Curl",
  "Seated_Dumbbell_Inner_Biceps_Curl",
  "Seated_Dumbbell_Palms-Down_Wrist_Curl",
  "Seated_Dumbbell_Palms-Up_Wrist_Curl",
  "Seated_Dumbbell_Press",
  "Seated_One-Arm_Dumbbell_Palms-Down_Wrist_Curl",
  "Seated_One-Arm_Dumbbell_Palms-Up_Wrist_Curl",
  "Seated_Side_Lateral_Raise",
  "See-Saw_Press_Alternating_Side_Press",
  "Side_Lateral_Raise",
  "Side_Laterals_to_Front_Raise",
  "Spell_Caster",
  "Split_Squat_with_Dumbbells",
  "Standing_Alternating_Dumbbell_Press",
  "Standing_Bent-Over_One-Arm_Dumbbell_Triceps_Extension",
  "Standing_Bent-Over_Two-Arm_Dumbbell_Triceps_Extension",
  "Standing_Concentration_Curl",
  "Standing_Dumbbell_Calf_Raise",
  "Standing_Dumbbell_Press",
  "Standing_Dumbbell_Reverse_Curl",
  "Standing_Dumbbell_Straight-Arm_Front_Delt_Raise_Above_Head",
  "Standing_Dumbbell_Upright_Row",
  "Standing_Inner-Biceps_Curl",
  "Standing_One-Arm_Dumbbell_Curl_Over_Incline_Bench",
  "Standing_One-Arm_Dumbbell_Triceps_Extension",
  "Standing_Palm-In_One-Arm_Dumbbell_Press",
  "Standing_Palms-In_Dumbbell_Press",
  "Stiff-Legged_Dumbbell_Deadlift",
  "Tate_Press",
  "Tricep_Dumbbell_Kickback",
  "Two-Arm_Dumbbell_Preacher_Curl",
  "Zottman_Curl",
  "Zottman_Preacher_Curl",
  // Kettlebells
  "Alternating_Floor_Press",
  "Alternating_Hang_Clean",
  "Alternating_Kettlebell_Press",
  "Alternating_Kettlebell_Row",
  "Alternating_Renegade_Row",
  "Bottoms-Up_Clean_From_The_Hang_Position",
  "Double_Kettlebell_Alternating_Hang_Clean",
  "Double_Kettlebell_Jerk",
  "Double_Kettlebell_Push_Press",
  "Double_Kettlebell_Snatch",
  "Double_Kettlebell_Windmill",
  "Extended_Range_One-Arm_Kettlebell_Floor_Press",
  "Front_Squats_With_Two_Kettlebells",
  "Kettlebell_Arnold_Press",
  "Kettlebell_One-Legged_Deadlift",
  "Kettlebell_Seated_Press",
  "Kettlebell_Seesaw_Press",
  "Kettlebell_Thruster",
  "Leg-Over_Floor_Press",
  "One-Arm_Kettlebell_Clean",
  "One-Arm_Kettlebell_Clean_and_Jerk",
  "One-Arm_Kettlebell_Floor_Press",
  "One-Arm_Kettlebell_Jerk",
  "One-Arm_Kettlebell_Military_Press_To_The_Side",
  "One-Arm_Kettlebell_Para_Press",
  "One-Arm_Kettlebell_Push_Press",
  "One-Arm_Kettlebell_Row",
  "One-Arm_Kettlebell_Snatch",
  "One-Arm_Kettlebell_Split_Jerk",
  "One-Arm_Kettlebell_Split_Snatch",
  "One-Arm_Kettlebell_Swings",
  "One-Arm_Open_Palm_Kettlebell_Clean",
  "Two-Arm_Kettlebell_Clean",
  "Two-Arm_Kettlebell_Jerk",
  "Two-Arm_Kettlebell_Military_Press",
  "Two-Arm_Kettlebell_Row",
  // Cables
  "Alternating_Cable_Shoulder_Press",
  "Bent_Over_Low-Pulley_Side_Lateral",
  "Bosu_Ball_Cable_Crunch_With_Side_Bends",
  "Cable_Crossover",
  "Cable_Deadlifts",
  "Cable_Hip_Adduction",
  "Cable_Internal_Rotation",
  "Cable_Iron_Cross",
  "Cable_One_Arm_Tricep_Extension",
  "Cable_Rear_Delt_Fly",
  "Cable_Seated_Lateral_Raise",
  "Cable_Shoulder_Press",
  "External_Rotation_with_Cable",
  "Flat_Bench_Cable_Flyes",
  "Front_Cable_Raise",
  "Full_Range-Of-Motion_Lat_Pulldown",
  "High_Cable_Curls",
  "Incline_Cable_Flye",
  "Kneeling_Single-Arm_High_Pulley_Row",
  "Low_Cable_Crossover",
  "One-Legged_Cable_Kickback",
  "One_Arm_Lat_Pulldown",
  "Overhead_Cable_Curl",
  "Seated_One-arm_Cable_Pulley_Rows",
  "Shotgun_Row",
  "Single-Arm_Cable_Crossover",
  "Standing_Cable_Chest_Press",
  "Standing_Low-Pulley_Deltoid_Raise",
  "Standing_Low-Pulley_One-Arm_Triceps_Extension",
  "Standing_One-Arm_Cable_Curl",
  // Barbell, machine and medicine ball
  "Bent_Over_One-Arm_Long_Bar_Row",
  "Incline_Bench_Pull",
  "One-Arm_Long_Bar_Row",
  "One-Arm_Medicine_Ball_Slam",
  "One_Arm_Floor_Press",
  "Single-Arm_Linear_Jammer",
  "Single-Leg_Leg_Extension",
  "Smith_Machine_One-Arm_Upright_Row",
  "Standing_Leg_Curl",
  "Supine_One-Arm_Overhead_Throw",
]);

const MUSCLE_MAP = {
  abdominals: "abdominals",
  abductors: "abductors",
  adductors: "adductors",
  biceps: "biceps",
  calves: "calves",
  chest: "chest",
  forearms: "forearms",
  glutes: "glutes",
  hamstrings: "hamstrings",
  lats: "lats",
  "lower back": "lower_back",
  "middle back": "middle_back",
  neck: "neck",
  quadriceps: "quadriceps",
  shoulders: "shoulders",
  traps: "traps",
  triceps: "triceps",
};

const EQUIPMENT_MAP = {
  barbell: "barbell",
  dumbbell: "dumbbell",
  machine: "machine",
  cable: "cable",
  kettlebells: "kettlebell",
  "e-z curl bar": "ez_bar",
  "body only": "bodyweight",
  bands: "bands",
  "medicine ball": "medicine_ball",
  "exercise ball": "exercise_ball",
  "foam roll": "foam_roll",
  other: "other",
};

const WEIGHTED_EQUIPMENT = new Set([
  "barbell",
  "dumbbell",
  "machine",
  "cable",
  "kettlebell",
  "ez_bar",
  "medicine_ball",
]);

const WEIGHTED_BODYWEIGHT_IDS = new Set([
  "Bench_Dips",
  "Chin-Up",
  "Dips_-_Chest_Version",
  "Dips_-_Triceps_Version",
  "Gironda_Sternum_Chins",
  "Kipping_Muscle_Up",
  "Mixed_Grip_Chin",
  "Muscle_Up",
  "One_Arm_Chin-Up",
  "Parallel_Bar_Dip",
  "Pullups",
  "Ring_Dips",
  "Rocky_Pull-Ups_Pulldowns",
  "Side_To_Side_Chins",
  "V-Bar_Pullup",
  "Weighted_Bench_Dip",
  "Weighted_Pull_Ups",
  "Wide-Grip_Rear_Pull-Up",
]);

const CARDIO_REPS_ONLY_IDS = new Set(["Burpees", "Jumping_Jacks"]);

const CARDIO_DURATION_ONLY_IDS = new Set([
  "Aqua_Jogging",
  "Butt_Kicks",
  "High_Knees",
  "Rope_Jumping",
  "Shadow_Boxing",
  "Stairmaster",
  "Step_Mill",
]);

const WEIGHT_DURATION_IDS = new Set([
  "Backward_Drag",
  "Bear_Crawl_Sled_Drags",
  "Conans_Wheel",
  "Crucifix",
  "Farmers_Walk",
  "Forward_Drag_with_Press",
  "Plate_Pinch",
  "Rickshaw_Carry",
  "Sled_Drag_-_Harness",
  "Sled_Overhead_Backward_Walk",
  "Sled_Push",
  "Standing_Olympic_Plate_Hand_Squeeze",
  "Yoke_Walk",
]);

const DURATION_IDS = new Set(["Battling_Ropes"]);

const OTHER_WEIGHT_REPS_IDS = new Set([
  "Atlas_Stone_Trainer",
  "Atlas_Stones",
  "Axle_Deadlift",
  "Car_Deadlift",
  "Circus_Bell",
  "Front_Plate_Raise",
  "Heavy_Bag_Thrust",
  "Keg_Load",
  "Log_Lift",
  "Lying_Face_Down_Plate_Neck_Resistance",
  "Lying_Face_Up_Plate_Neck_Resistance",
  "Otis-Up",
  "Plate_Twist",
  "Power_Stairs",
  "Reverse_Plate_Curls",
  "Rickshaw_Deadlift",
  "Sandbag_Load",
  "Seated_Band_Hamstring_Curl",
  "Seated_Head_Harness_Neck_Resistance",
  "Sled_Overhead_Triceps_Extension",
  "Sled_Reverse_Flye",
  "Sled_Row",
  "Sledgehammer_Swings",
  "Svend_Press",
  "Tire_Flip",
  "Trap_Bar_Deadlift",
  "Weighted_Sit-Ups_-_With_Bands",
  "Weighted_Squat",
  "Wrist_Roller",
]);

const BAND_WEIGHT_REPS_IDS = new Set([
  "Band_Good_Morning",
  "Band_Good_Morning_Pull_Through",
  "Bench_Press_-_With_Bands",
  "Calf_Raises_-_With_Bands",
  "Hip_Lift_with_Band",
  "Squats_-_With_Bands",
  "Upright_Row_-_With_Bands",
]);

function mapMuscles(rawMuscles, sourceId, field) {
  if (!Array.isArray(rawMuscles)) {
    throw new Error(`Expected array for ${field} on ${sourceId}`);
  }
  const result = [];
  const seen = new Set();
  for (const raw of rawMuscles) {
    const key = String(raw).trim().toLowerCase();
    const mapped = MUSCLE_MAP[key];
    if (!mapped) {
      throw new Error(`Unknown muscle "${raw}" in ${field} on ${sourceId}`);
    }
    if (!seen.has(mapped)) {
      seen.add(mapped);
      result.push(mapped);
    }
  }
  return result;
}

function mapEquipment(rawEquipment, sourceId) {
  if (rawEquipment === null || rawEquipment === undefined) {
    return null;
  }
  const key = String(rawEquipment).trim().toLowerCase();
  const mapped = EQUIPMENT_MAP[key];
  if (!mapped) {
    throw new Error(`Unknown equipment "${rawEquipment}" on ${sourceId}`);
  }
  return mapped;
}

function inferExerciseKind(raw, equipment) {
  const { id, name, category, force } = raw;

  // 1. Assisted bodyweight exercises (e.g., Band Assisted Pull-Up).
  if (/\bassisted\b/i.test(name)) {
    return "assistedBodyweight";
  }

  // 2. Stretching & foam rolling are always duration-based.
  if (category === "stretching") {
    return "duration";
  }

  // 3. Cardio: distinguish bodyweight reps, duration-only, and distance+duration.
  if (category === "cardio") {
    if (CARDIO_REPS_ONLY_IDS.has(id)) return "repsOnly";
    if (CARDIO_DURATION_ONLY_IDS.has(id)) return "duration";
    return "distanceDuration";
  }

  // 4. Weighted holds / loaded carries / sled drags.
  if (WEIGHT_DURATION_IDS.has(id)) {
    return "weightDuration";
  }

  // 5. Explicit timed non-static exercises (e.g., Battling Ropes).
  if (DURATION_IDS.has(id)) {
    return "duration";
  }

  // 6. Non-stretching static / isometric exercises.
  if (force === "static") {
    return WEIGHTED_EQUIPMENT.has(equipment ?? "")
      ? "weightDuration"
      : "duration";
  }

  // 7. Bodyweight movements commonly loaded with added weight (pull-ups, dips, chin-ups).
  if (WEIGHTED_BODYWEIGHT_IDS.has(id)) {
    return "weightedBodyweight";
  }

  // 8. Standard weighted implements.
  if (WEIGHTED_EQUIPMENT.has(equipment ?? "")) {
    return "weightReps";
  }

  // 9. Bands: barbell+band powerlifting movements vs pure band resistance.
  if (equipment === "bands") {
    return BAND_WEIGHT_REPS_IDS.has(id) || category === "powerlifting"
      ? "weightReps"
      : "repsOnly";
  }

  // 10. Exercise ball: only explicitly weighted ball movements take weight.
  if (equipment === "exercise_ball") {
    return /\bweighted\b/i.test(name) ? "weightReps" : "repsOnly";
  }

  // 11. Other implements: weighted implements (plates, trap bar, stones, logs, sled pulls)
  // vs unweighted calisthenics / plyometrics (ab roller, box jumps, inverted rows).
  if (equipment === "other") {
    return OTHER_WEIGHT_REPS_IDS.has(id) || /\bweighted\b/i.test(name)
      ? "weightReps"
      : "repsOnly";
  }

  // 12. Remaining bodyweight movements.
  return "repsOnly";
}

function normalizeInstructions(rawInstructions, sourceId) {
  if (!Array.isArray(rawInstructions)) {
    throw new Error(`Expected instructions array on ${sourceId}`);
  }
  return rawInstructions
    .map((step) => String(step).trim())
    .filter((step) => step.length > 0);
}

export function buildExerciseLibrary(
  rawEntries,
  {
    hiddenSourceIds = HIDDEN_SOURCE_IDS,
    twoSidedSourceIds = TWO_SIDED_SOURCE_IDS,
  } = {},
) {
  if (!Array.isArray(rawEntries) || rawEntries.length === 0) {
    throw new Error("Expected non-empty array of free-exercise-db entries");
  }

  const hiddenSet = new Set(hiddenSourceIds);
  const twoSidedSet = new Set(twoSidedSourceIds);
  const seenSourceIds = new Set();
  const seenUuids = new Set();
  const exercises = [];

  for (const raw of rawEntries) {
    const sourceId = String(raw.id ?? "").trim();
    if (!sourceId) {
      throw new Error("Encountered exercise entry with empty id");
    }
    if (seenSourceIds.has(sourceId)) {
      throw new Error(`Duplicate source id: ${sourceId}`);
    }
    seenSourceIds.add(sourceId);

    const name = String(raw.name ?? "").trim();
    if (!name) {
      throw new Error(`Empty exercise name for ${sourceId}`);
    }

    const id = libraryExerciseId(sourceId);
    if (seenUuids.has(id)) {
      throw new Error(`UUID collision for ${sourceId}: ${id}`);
    }
    seenUuids.add(id);

    const equipment = mapEquipment(raw.equipment, sourceId);
    const kind = inferExerciseKind(raw, equipment);
    const primaryMuscles = mapMuscles(
      raw.primaryMuscles,
      sourceId,
      "primaryMuscles",
    );
    const secondaryMuscles = mapMuscles(
      raw.secondaryMuscles,
      sourceId,
      "secondaryMuscles",
    ).filter((m) => !primaryMuscles.includes(m));
    const instructions = normalizeInstructions(raw.instructions, sourceId);

    const entry = {
      id,
      name,
      kind,
      equipment,
      primaryMuscles,
      secondaryMuscles,
      instructions,
    };
    if (hiddenSet.has(sourceId)) {
      entry.hidden = true;
    }
    if (twoSidedSet.has(sourceId)) {
      if (kind !== "weightReps") {
        throw new Error(
          `TWO_SIDED_SOURCE_IDS contains "${sourceId}", which is ${kind}, not weightReps`,
        );
      }
      entry.sides = 2;
    }
    exercises.push(entry);
  }

  for (const requiredId of REQUIRED_SOURCE_IDS) {
    if (!seenSourceIds.has(requiredId)) {
      throw new Error(
        `Missing required exercise source ID "${requiredId}" expected by apps/mobile`,
      );
    }
    if (hiddenSet.has(requiredId)) {
      throw new Error(
        `Required exercise source ID "${requiredId}" cannot be hidden`,
      );
    }
  }

  for (const hiddenId of hiddenSet) {
    if (!seenSourceIds.has(hiddenId)) {
      throw new Error(
        `HIDDEN_SOURCE_IDS contains unknown exercise source ID "${hiddenId}"`,
      );
    }
  }

  for (const twoSidedId of twoSidedSet) {
    if (!seenSourceIds.has(twoSidedId)) {
      throw new Error(
        `TWO_SIDED_SOURCE_IDS contains unknown exercise source ID "${twoSidedId}"`,
      );
    }
  }

  // Deterministic alphabetical order by lowercase name, tie-break by exact name then UUID.
  exercises.sort((a, b) => {
    const aLower = a.name.toLowerCase();
    const bLower = b.name.toLowerCase();
    if (aLower !== bLower) return aLower < bLower ? -1 : 1;
    if (a.name !== b.name) return a.name < b.name ? -1 : 1;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });

  return {
    libraryVersion: LIBRARY_VERSION,
    exercises,
  };
}

function parseArgs(argv) {
  let input = null;
  let check = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--check") {
      check = true;
    } else if (arg === "--input") {
      const next = argv[i + 1];
      if (!next) throw new Error("--input requires a file path");
      input = next;
      i++;
    } else if (arg === "--help" || arg === "-h") {
      console.log(
        "Usage: node scripts/build-exercise-library.mjs [--input <path>] [--check]",
      );
      process.exit(0);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return { input, check };
}

function exerciseCachePath() {
  const root =
    process.env.EXERCISE_LIBRARY_CACHE ||
    resolve(
      process.env.XDG_CACHE_HOME || resolve(homedir(), ".cache"),
      "lite-exercise-library",
    );
  return resolve(root, `${FREE_EXERCISE_DB_COMMIT}.json`);
}

function sha256Hex(buf) {
  return createHash("sha256").update(buf).digest("hex");
}

async function loadRawExercises(inputPath) {
  if (inputPath) {
    return JSON.parse(readFileSync(resolve(inputPath), "utf8"));
  }
  const cachePath = exerciseCachePath();
  try {
    const cached = readFileSync(cachePath);
    if (sha256Hex(cached) === FREE_EXERCISE_DB_SHA256) {
      return JSON.parse(cached.toString("utf8"));
    }
  } catch {
    // Cache miss or unreadable cache directory; fall through to network fetch.
  }

  const response = await fetch(FREE_EXERCISE_DB_URL);
  if (!response.ok) {
    throw new Error(
      `Failed to fetch ${FREE_EXERCISE_DB_URL}: ${response.status} ${response.statusText}`,
    );
  }
  const bytes = Buffer.from(await response.arrayBuffer());
  if (sha256Hex(bytes) !== FREE_EXERCISE_DB_SHA256) {
    throw new Error(
      `Downloaded ${FREE_EXERCISE_DB_URL} does not match expected SHA256`,
    );
  }

  const tmpPath = `${cachePath}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  try {
    mkdirSync(dirname(cachePath), { recursive: true });
    writeFileSync(tmpPath, bytes);
    renameSync(tmpPath, cachePath);
  } catch {
    try {
      rmSync(tmpPath, { force: true });
    } catch {
      // Ignore cleanup failures in read-only environments.
    }
  }
  return JSON.parse(bytes.toString("utf8"));
}

/**
 * Enforces the append-only rules from `docs/sync/data-model.md`:
 * - Never remove or change any previously shipped exercise `id`.
 * - Bump `LIBRARY_VERSION` whenever the exercise catalog changes.
 */
export function validateLibraryUpdate(previousLibrary, nextLibrary) {
  const nextIds = new Set(nextLibrary.exercises.map((ex) => ex.id));
  const missing = previousLibrary.exercises.filter((ex) => !nextIds.has(ex.id));
  if (missing.length > 0) {
    const sample = missing
      .slice(0, 5)
      .map((ex) => `${ex.name} (${ex.id})`)
      .join(", ");
    throw new Error(
      `Refusing to remove ${missing.length} previously shipped exercise ID(s): ${sample}. ` +
        "Stay on the current FREE_EXERCISE_DB_COMMIT or carry dropped entries forward from the existing exercises.json with hidden: true.",
    );
  }

  const exercisesChanged =
    JSON.stringify(previousLibrary.exercises) !==
    JSON.stringify(nextLibrary.exercises);
  if (
    exercisesChanged &&
    nextLibrary.libraryVersion <= previousLibrary.libraryVersion
  ) {
    throw new Error(
      `Exercise catalog changed without bumping LIBRARY_VERSION (existing: ${previousLibrary.libraryVersion}, next: ${nextLibrary.libraryVersion}).`,
    );
  }
}

async function main() {
  const { input, check } = parseArgs(process.argv.slice(2));
  const raw = await loadRawExercises(input);
  const library = buildExerciseLibrary(raw);
  const serialized = `${JSON.stringify(library, null, 2)}\n`;

  if (check) {
    const existing = JSON.parse(readFileSync(OUTPUT_PATH, "utf8"));
    if (JSON.stringify(existing) !== JSON.stringify(library)) {
      console.error(
        "packages/core/library/exercises.json is out of date. Run: node scripts/build-exercise-library.mjs && pnpm format",
      );
      process.exit(1);
    }
    console.log(
      `OK: ${library.exercises.length} exercises match pinned commit ${FREE_EXERCISE_DB_COMMIT}.`,
    );
    return;
  }

  if (existsSync(OUTPUT_PATH)) {
    const existing = JSON.parse(readFileSync(OUTPUT_PATH, "utf8"));
    validateLibraryUpdate(existing, library);
  }

  mkdirSync(dirname(OUTPUT_PATH), { recursive: true });
  writeFileSync(OUTPUT_PATH, serialized, "utf8");

  const kindCounts = {};
  for (const ex of library.exercises) {
    kindCounts[ex.kind] = (kindCounts[ex.kind] ?? 0) + 1;
  }
  console.log(
    `Wrote ${library.exercises.length} exercises (libraryVersion ${library.libraryVersion}) to packages/core/library/exercises.json`,
  );
  console.log("Kind breakdown:", kindCounts);
}

if (resolve(process.argv[1] ?? "") === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
