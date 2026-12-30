// What the lab server and the CLI both need: where things are, which labs run, and their experiments.
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
} from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const ROOT = resolve(fileURLToPath(new URL("../..", import.meta.url)));
/** Outside every checkout, so notes outlive branches and all labs share them. */
export const HOME =
  process.env.LITE_LAB_HOME ?? join(homedir(), ".local/share/lite-lab");
export const BOARD = join(HOME, "board.json");
export const LABS = join(HOME, "labs");
mkdirSync(LABS, { recursive: true });

/** Every lab `up` has set up: `{ name, dir, port, url, agent }`. `agent` is what wake.mjs needs. */
export const readLabs = () =>
  readdirSync(LABS)
    .filter((file) => file.endsWith(".json"))
    .flatMap((file) => {
      try {
        return [JSON.parse(readFileSync(join(LABS, file), "utf8"))];
      } catch (e) {
        if (e.code === "ENOENT") return []; // `down` took it away just now.
        throw e;
      }
    });

/** The working example is for whoever writes experiments. The page never offers it for review. */
export const isExample = ({ id }) => id === "sample";

/** The experiments in a checkout, read fresh each time. One that can't load says so instead of hiding the rest. */
export async function readExperiments(dir) {
  const folder = join(dir, "apps/mobile/lab/experiments");
  if (!existsSync(folder)) return [];
  const found = readdirSync(folder, { withFileTypes: true }).filter((e) =>
    e.isDirectory(),
  );
  return Promise.all(
    found.map(async ({ name: id }) => {
      const file = join(folder, id, "index.ts");
      const letters = readdirSync(join(folder, id))
        .filter((name) => /^[a-z]\.tsx$/.test(name))
        .map((name) => name[0].toUpperCase())
        .sort();
      // Without versions it's a change to the screen itself, shown next to how the screen was.
      const versions = letters.length
        ? ["current", ...letters]
        : ["before", "current"];
      try {
        const { default: meta } = await import(
          `${pathToFileURL(file)}?${statSync(file).mtimeMs}`
        );
        const path = meta.path ?? `/${meta.route.replace(/(^|\/)index$/, "")}`;
        if (path.includes("["))
          throw new Error(`${meta.route} needs a \`path\` to open`);
        return { id, versions, about: {}, switches: {}, ...meta, path };
      } catch (e) {
        return {
          id,
          title: id,
          versions,
          about: {},
          switches: {},
          path: "/",
          error: String(e),
        };
      }
    }),
  );
}

export function loadPlaywright() {
  try {
    return createRequire(join(ROOT, "tests/demo/package.json"))("playwright");
  } catch {
    throw new Error(
      "Playwright isn't installed. Run (cd tests/demo && pnpm install --ignore-workspace)",
    );
  }
}
