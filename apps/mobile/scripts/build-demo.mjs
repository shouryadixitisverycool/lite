// Builds the public browser demo into apps/mobile/dist/demo:
//   pnpm --filter @lite/mobile demo
// demo.config.json holds the path it's hosted under, "" for the root of a domain.
import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  readdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const app = fileURLToPath(new URL("..", import.meta.url));
const out = join(app, "dist/demo");
const clearCache = process.argv.includes("--clear");

// metro.config.js keys cacheVersion on EXPO_PUBLIC_DEMO, demo.config.json, and
// EXPO_PUBLIC_WEB_PREVIEW, so repeat builds reuse Metro's cache without --clear.
const exportArgs = ["exec", "expo", "export", "-p", "web", "--output-dir", out];
if (clearCache) exportArgs.push("--clear");
execFileSync("pnpm", exportArgs, {
  cwd: app,
  stdio: "inherit",
  env: { ...process.env, EXPO_PUBLIC_DEMO: "1", EXPO_PUBLIC_WEB_PREVIEW: "" },
});

// Hosts skip folders that start with a dot, GitHub's Pages upload included, and
// Expo keeps pnpm's packages in one, with the database's wasm among them.
const packages = join(out, "assets/__node_modules");
renameSync(join(packages, ".pnpm"), join(packages, "pnpm"));
const scripts = join(out, "_expo");
for (const file of readdirSync(scripts, { recursive: true })) {
  if (!file.endsWith(".js")) continue;
  const path = join(scripts, file);
  const code = readFileSync(path, "utf8");
  writeFileSync(
    path,
    code.replaceAll("/__node_modules/.pnpm/", "/__node_modules/pnpm/"),
  );
}

// The browser itself refuses any request outside the site. The app's own code
// doesn't make one either (tests/demo).
const policy = [
  "default-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  // blob: is the file you pick for a Hevy import.
  "connect-src 'self' blob:",
  "worker-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join("; ");
const index = join(out, "index.html");
const html = readFileSync(index, "utf8");
const page = html
  .replace(
    '<meta charset="utf-8" />',
    `$&
    <meta http-equiv="Content-Security-Policy" content="${policy}" />
    <meta name="description" content="Try lite, a gym tracker for you and your friends." />`,
  )
  .replace("<title>Lite</title>", "<title>lite demo</title>");
if (!page.includes(policy) || !page.includes("<title>lite demo</title>"))
  throw new Error(
    "Expo's index.html changed, so the demo's tags have no place",
  );
writeFileSync(index, page);
// GitHub Pages serves this for a path with no file, like /lite/friends.
copyFileSync(index, join(out, "404.html"));
