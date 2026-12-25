// Read the actual end poses without loading the app, Expo or the GPU.
import { registerHooks } from "node:module";

const stage = new URL("../../../src/stage/", import.meta.url);
const skeleton = new URL("body/skeleton.ts", stage);
registerHooks({
  resolve(name, context, next) {
    if (context.parentURL?.startsWith(stage.href) && name.startsWith(".")) {
      if (name === "./body") return { shortCircuit: true, url: skeleton.href };
      if (!name.endsWith(".ts")) return next(`${name}.ts`, context);
    }
    return next(name, context);
  },
});

const { MOVES } = await import(new URL("moves.ts", stage));
const { solveRig } = await import(skeleton);
const poses = {};
for (const [move, figure] of [
  ["hinge", "female"],
  ["crunch", "male"],
]) {
  const { skin } = solveRig(MOVES[move].at(1), figure);
  poses[move] = skin.map((bone) => Array.from(bone));
}
process.stdout.write(JSON.stringify(poses));
