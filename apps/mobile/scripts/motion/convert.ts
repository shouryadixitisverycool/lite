// Turns clips of github.com/cihataykas/talktofit-3d-exercises (MIT) into the
// movements in src/stage/motion/data.ts, fitted to both of our bodies.
//
//   node --import ./scripts/motion/resolve.mjs scripts/motion/convert.ts <their data/clips> [--check]
//
// --check measures the result instead of writing it.
import { execFile } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { deflateRawSync } from "node:zlib";
import {
  decodeMotion,
  encodeMotion,
  type Form,
  type Motion,
} from "../../src/stage/motion/format";
import { readClip } from "./clip";
import { type FitWants, fitForm } from "./fit";
import { type Errors, measure } from "./measure";
import { FIT_TOLERANCE, MOVE_TOLERANCE, rowsOf, thin } from "./source";

interface Wanted extends FitWants, Pick<Motion, "stand" | "hands"> {
  clip: string;
  forms: string[];
}

/** What someone decides by hand for each exercise. The rest is worked out. */
const WANTED: Record<string, Wanted> = {
  squat: {
    clip: "barbell-squat",
    stand: "floor",
    hands: "shoulders",
    forms: ["good", "knees", "lean", "half"],
  },
  bench: {
    clip: "barbell-bench-press",
    stand: "bench",
    hands: "bar",
    touch: "chest",
    forms: ["good", "flare", "half", "hips"],
  },
  deadlift: {
    clip: "barbell-deadlift",
    stand: "floor",
    hands: "bar",
    touch: "floor",
    forms: ["good", "back", "squat", "over"],
  },
  pullup: {
    clip: "pull-ups",
    stand: "bar",
    hands: "fixed",
    forms: ["good", "half", "kick", "neck"],
  },
  curl: {
    clip: "dumbbell-curl",
    stand: "floor",
    hands: "free",
    forms: ["good", "swing", "drift", "wrists"],
  },
};

const [folder, flag, only] = process.argv.slice(2);
if (!folder) throw new Error("Say where their clips are.");

interface Done {
  data: string;
  sizes: Record<string, number | string>;
  errors: Record<string, Record<string, number>>;
}

function convert(folder: string, name: string): Done {
  const want = WANTED[name] as Wanted;
  const errors: Done["errors"] = {};
  const clip = readClip(join(folder, `${want.clip}-male.bin`));
  const first = clip.paths.good?.[0]?.side(1);
  if (!first) throw new Error(`${want.clip} has no good form`);
  // Lying down, feet are measured from the hips. Standing, ankles are at z = 0.
  const ankleZ = want.stand === "bench" ? 0.21 - first.hip[2] : -first.ankle[2];
  const rows = Object.fromEntries(
    want.forms.map((f) => [f, rowsOf(clip, f, ankleZ, true)]),
  );
  const good = rows.good as Float32Array[];
  const forms = want.forms.map((id): Form => {
    const r = rows[id] as Float32Array[];
    const fit = (figure: "male" | "female") =>
      thin(fitForm(want, figure, r, good, clip, id, want), FIT_TOLERANCE);
    return {
      id,
      moves: thin(r, MOVE_TOLERANCE.slice(0, r[0]?.length)),
      fits: { male: fit("male"), female: fit("female") },
    };
  });
  const bytes = encodeMotion({
    stand: want.stand,
    hands: want.hands,
    seconds: clip.depth.length / clip.fps,
    forms,
  });
  const small = (f: Form[]) =>
    deflateRawSync(
      encodeMotion({
        stand: want.stand,
        hands: want.hands,
        seconds: 1,
        forms: f,
      }),
      { level: 9 },
    ).length;
  const sizes = {
    raw: bytes.length,
    deflated: small(forms),
    goodOnly: small(forms.slice(0, 1)),
    keys: forms
      .map(
        (f) =>
          `${f.id}:${f.moves.keys.length}/${f.fits.male.keys.length}/${f.fits.female.keys.length}`,
      )
      .join(" "),
  };
  // Measures what the phone will play: the bytes, read back.
  const motion = decodeMotion(bytes);
  for (const form of motion.forms)
    for (const figure of ["male", "female"] as const) {
      const e: Errors = measure(
        motion,
        form,
        figure,
        rows[form.id] as Float32Array[],
      );
      errors[`${name} ${form.id} ${figure}`] = Object.fromEntries(
        Object.entries(e).map(([k, v]) => [k, Math.round(v * 10) / 10]),
      );
    }
  return { data: Buffer.from(bytes).toString("base64"), sizes, errors };
}

if (only) process.stdout.write(JSON.stringify(convert(folder, only)));
else {
  // Every exercise on its own core.
  const run = promisify(execFile);
  const names = Object.keys(WANTED);
  const all = await Promise.all(
    names.map(async (name) => {
      const args = [
        ...process.execArgv,
        fileURLToPath(import.meta.url),
        folder,
        "--one",
        name,
      ];
      return JSON.parse((await run(process.execPath, args)).stdout) as Done;
    }),
  );
  const out = Object.fromEntries(names.map((n, i) => [n, all[i]?.data]));
  console.table(Object.fromEntries(names.map((n, i) => [n, all[i]?.sizes])));
  console.table(Object.assign({}, ...all.map((d) => d.errors)));
  if (flag !== "--check") {
    const license = readFileSync(
      new URL("../../src/stage/motion/LICENSE-talktofit.txt", import.meta.url),
      "utf8",
    ).trim();
    writeFileSync(
      new URL("../../src/stage/motion/data.ts", import.meta.url),
      `// Generated by scripts/motion/convert.ts. Do not edit by hand.
// The movements come from TalktoFit 3D Exercises v2.0.0, commit f28f0b3b:
// https://github.com/cihataykas/talktofit-3d-exercises

/** Their licence, which has to come along wherever the movements go, the built app included. */
export const MOTION_LICENSE = ${JSON.stringify(license)};

/** Each exercise in the bytes of format.ts, as base64. */
export const MOTION_DATA = ${JSON.stringify(out, null, 2)} as const;
`,
    );
  }
}
