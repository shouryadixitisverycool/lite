const { existsSync } = require("node:fs");
const { join, relative, sep } = require("node:path");
const { getDefaultConfig } = require("expo/metro-config");
const { basePath } = require("./demo.config.json");

const config = getDefaultConfig(__dirname);
config.resolver.assetExts.push("wasm", "bin");

// The UI lab is for the dev server only (lab/entry.tsx). A build where the app itself reaches it fails here.
const lab = join(__dirname, "lab") + sep;
const { resolveRequest } = config.resolver;
const resolve = (context, name, platform) =>
  (resolveRequest ?? context.resolveRequest)(context, name, platform);

/** Finds each file of the app in the lab's copy of how it was before a change (scripts/lab/before.mjs). */
function resolveBefore(context, name, platform, copy) {
  const repo = join(__dirname, "../..");
  const inCopy = (file) => join(copy, relative(repo, file));
  const from = context.originModulePath;
  // Packages are only installed next to the real files.
  const real = from.startsWith(copy) ? join(repo, relative(copy, from)) : from;
  if (
    name.startsWith("@/") ||
    (name.startsWith(".") && existsSync(inCopy(join(real, ".."))))
  )
    try {
      return resolve(
        { ...context, originModulePath: inCopy(real) },
        name.replace(/^@\//, `${inCopy(join(__dirname, "src"))}/`),
        platform,
      );
    } catch {
      // It isn't part of the copy, like a picture or a file of the lab.
    }
  const found = resolve({ ...context, originModulePath: real }, name, platform);
  return found.filePath && existsSync(inCopy(found.filePath))
    ? { ...found, filePath: inCopy(found.filePath) }
    : found;
}

config.resolver.resolveRequest = (context, name, platform) => {
  const { before } = context.customResolverOptions ?? {};
  if (/^[0-9a-f]{12}$/.test(before))
    return resolveBefore(context, name, platform, join(lab, "before", before));
  const found = resolve(context, name, platform);
  const from = context.originModulePath;
  if (
    found.filePath?.startsWith(lab) &&
    [join(__dirname, "src"), join(__dirname, "../../packages")].some((dir) =>
      from.startsWith(dir + sep),
    )
  )
    throw new Error(`${from} imports the UI lab, which can't ship: ${name}`);
  return found;
};

// Key the Metro transform cache by demo/preview mode and demo basePath so
// switching modes never serves stale modules and build-demo can skip --clear.
const demo = process.env.EXPO_PUBLIC_DEMO === "1" ? `1:${basePath}` : "0";
const preview = (process.env.EXPO_PUBLIC_WEB_PREVIEW ?? "")
  .trim()
  .toLowerCase();
config.cacheVersion = `${config.cacheVersion ?? "1"}:demo=${demo}:preview=${preview}`;

module.exports = config;
