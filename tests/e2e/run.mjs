// Builds lite-server once per e2e invocation (when LITE_E2E_SERVER_BIN is unset
// and LITE_TEST_DATABASE_URL is set) so concurrent test files share one binary
// instead of running `go build` repeatedly.
import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const serverDir = resolve(here, "../../server");

const MODES = {
  suite: [
    [
      "--test",
      "--test-concurrency=4",
      "--test-timeout=300000",
      "./sync.e2e.test.ts",
      "./social.e2e.test.ts",
      "./version-skew.e2e.test.ts",
      "./import.e2e.test.ts",
    ],
    [
      "--test",
      "--test-concurrency=1",
      "--test-timeout=300000",
      "./live-latency.e2e.test.ts",
    ],
  ],
  chaos: [
    [
      "--test",
      "--test-concurrency=1",
      "--test-timeout=300000",
      "./chaos.e2e.test.ts",
    ],
  ],
};

const mode = process.argv[2];
const steps = mode && Object.hasOwn(MODES, mode) ? MODES[mode] : null;
if (!steps) {
  console.error("Usage: node ./run.mjs <suite|chaos> [extra node --test args]");
  process.exit(2);
}
const extraArgs = process.argv.slice(3);

let buildDir = null;
const cleanup = () => {
  if (!buildDir) return;
  const dir = buildDir;
  buildDir = null;
  rmSync(dir, { recursive: true, force: true });
};
process.once("exit", cleanup);

let activeChild = null;
for (const sig of ["SIGINT", "SIGTERM"]) {
  process.on(sig, () => {
    if (activeChild && activeChild.exitCode === null) {
      activeChild.kill(sig);
    } else {
      cleanup();
      process.exit(sig === "SIGINT" ? 130 : 143);
    }
  });
}

function runNode(args, env) {
  return new Promise((resolveCode, reject) => {
    const child = spawn(process.execPath, args, {
      cwd: here,
      env,
      stdio: "inherit",
    });
    activeChild = child;
    child.once("error", reject);
    child.once("exit", (code, signal) => {
      activeChild = null;
      if (signal) {
        resolveCode(signal === "SIGINT" ? 130 : 143);
      } else {
        resolveCode(code ?? 1);
      }
    });
  });
}

const env = { ...process.env };
try {
  if (env.LITE_TEST_DATABASE_URL && !env.LITE_E2E_SERVER_BIN) {
    buildDir = mkdtempSync(join(tmpdir(), "lite-e2e-bin-"));
    const bin = join(buildDir, "lite-server");
    execFileSync("go", ["build", "-o", bin, "./cmd/lite-server"], {
      cwd: serverDir,
      env,
      stdio: "inherit",
    });
    env.LITE_E2E_SERVER_BIN = bin;
  }

  for (const step of steps) {
    const code = await runNode([...step, ...extraArgs], env);
    if (code !== 0) {
      process.exitCode = code;
      break;
    }
  }
} finally {
  cleanup();
}
