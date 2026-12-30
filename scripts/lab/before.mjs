// The app's code from before a change, so the lab can show a screen as it was. Metro builds a second app from it when
// a page asks for one (apps/mobile/metro.config.js). It has to be inside the checkout, or Metro can't see it.
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { ROOT } from "./labs.mjs";

const HOME = join(ROOT, "apps/mobile/lab/before");
const CODE = ["apps/mobile/src", "packages/core/src"];

/** Copies the code this branch started from, unless it's there, and returns the name of its folder. */
export function codeBefore(ref = "origin/main") {
  const options = { cwd: ROOT, maxBuffer: 1e9 };
  const name = execFileSync("git", ["merge-base", "HEAD", ref], options)
    .toString()
    .slice(0, 12);
  const folder = join(HOME, name);
  if (existsSync(folder)) return { name, isNew: false };
  if (
    spawnSync("git", ["cat-file", "-e", `${name}:apps/mobile/lab`], options)
      .status
  )
    throw new Error(
      `The app at ${ref} doesn't have the lab in it. Name another branch with \`before\` in index.ts.`,
    );
  const part = `${folder}.part`;
  rmSync(part, { recursive: true, force: true });
  mkdirSync(part, { recursive: true });
  const tests = ":(exclude,glob)**/*.test.*";
  const tar = execFileSync(
    "git",
    ["archive", name, "--", ...CODE, tests],
    options,
  );
  execFileSync("tar", ["-x", "-C", part], { input: tar });
  renameSync(part, folder);
  return { name, isNew: true };
}
