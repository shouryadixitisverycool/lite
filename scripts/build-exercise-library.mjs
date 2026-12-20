#!/usr/bin/env node
/**
 * Generates `packages/core/library/exercises.json` from a pinned commit of
 * `yuhonas/free-exercise-db` (Unlicense, public domain — data only, no images).
 *
 * Usage:
 *   node scripts/build-exercise-library.mjs
 *   node scripts/build-exercise-library.mjs --input /path/to/free-exercise-db.json
 *   node scripts/build-exercise-library.mjs --check [--input /path/to/free-exercise-db.json]
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { libraryExerciseId } from "../packages/core/src/protocol/ids.ts";

export const FREE_EXERCISE_DB_REPO = "yuhonas/free-exercise-db";
export const FREE_EXERCISE_DB_COMMIT =
  "a304abf2afcf2d2e89db658431f2a1ae52b5ebf1";
export const FREE_EXERCISE_DB_URL = `https://raw.githubusercontent.com/${FREE_EXERCISE_DB_REPO}/${FREE_EXERCISE_DB_COMMIT}/dist/exercises.json`;
export const LIBRARY_VERSION = 1;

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
  { hiddenSourceIds = HIDDEN_SOURCE_IDS } = {},
) {
  if (!Array.isArray(rawEntries) || rawEntries.length === 0) {
    throw new Error("Expected non-empty array of free-exercise-db entries");
  }

  const hiddenSet = new Set(hiddenSourceIds);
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

async function loadRawExercises(inputPath) {
  if (inputPath) {
    return JSON.parse(readFileSync(resolve(inputPath), "utf8"));
  }
  const response = await fetch(FREE_EXERCISE_DB_URL);
  if (!response.ok) {
    throw new Error(
      `Failed to fetch ${FREE_EXERCISE_DB_URL}: ${response.status} ${response.statusText}`,
    );
  }
  return response.json();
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
