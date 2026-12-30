import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

// Importing it from labs.mjs would make the notes folder in your home.
const ROOT = join(import.meta.dirname, "../..");
const mobile = join(ROOT, "apps/mobile");
const { resolver } = createRequire(import.meta.url)(
  join(mobile, "metro.config.js"),
);
const resolveFrom = (from, to) =>
  resolver.resolveRequest(
    {
      originModulePath: join(mobile, from),
      resolveRequest: () => ({
        type: "sourceFile",
        filePath: join(mobile, to),
      }),
    },
    "./somewhere",
    "android",
  );

test("Metro stops when the app imports the lab", () => {
  assert.throws(
    () => resolveFrom("src/app/index.tsx", "lab/seed.ts"),
    /can't ship/,
  );
  resolveFrom("lab/root.tsx", "lab/seed.ts");
  resolveFrom("src/app/index.tsx", "src/ui/kit.tsx");
});

const folder = mkdtempSync(join(tmpdir(), "lab-release-"));
after(() => rmSync(folder, { recursive: true, force: true }));
const check = (text) => {
  const file = join(folder, "app.js");
  writeFileSync(file, text);
  return spawnSync("node", [join(ROOT, "scripts/lab/check-release.mjs"), file])
    .status;
};

test("the release check finds the lab, and says when it can't read the app", () => {
  assert.equal(check("Start empty workout"), 0);
  assert.equal(check("Start empty workout lite-ui-lab-is-in-this-bundle"), 1);
  assert.equal(check("something else"), 1);
});
