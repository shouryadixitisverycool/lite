#!/usr/bin/env node
// Proves that a built app has nothing of the UI lab in it.
// usage: check-release.mjs <bundle, or a folder of them>...
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const source = readFileSync(
  fileURLToPath(new URL("../../apps/mobile/lab/state.ts", import.meta.url)),
  "utf8",
);
/** Text that every lab bundle has in it, since each part of the lab needs its state. */
const mark = source.match(/LAB_MARK = "([^"]+)"/)?.[1];
/** Text of the app's own, to show that this can read the bundle at all. */
const CONTROL = "Start empty workout";

const files = process.argv.slice(2).flatMap((path) =>
  statSync(path).isDirectory()
    ? readdirSync(path, { recursive: true })
        .map((name) => join(path, name))
        .filter((file) => statSync(file).isFile())
    : [path],
);
const having = (text) =>
  files.filter((file) => readFileSync(file).includes(text));

const fail = (words) => {
  console.error(`::error::${words}`);
  process.exit(1);
};
if (!mark) fail("lab/state.ts has no LAB_MARK");
if (!having(CONTROL).length)
  fail(
    `"${CONTROL}" isn't in ${files.length} files, so this can't tell what's in the app`,
  );
const found = having(mark);
if (found.length) fail(`The UI lab is in ${found.join(", ")}`);
console.log(`No UI lab in ${files.length} files`);
