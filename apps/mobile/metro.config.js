const { join, sep } = require("node:path");
const { getDefaultConfig } = require("expo/metro-config");
const { basePath } = require("./demo.config.json");

const config = getDefaultConfig(__dirname);
config.resolver.assetExts.push("wasm", "bin");

// The UI lab is for the dev server only (lab/entry.tsx). A build where the app itself reaches it fails here.
const lab = join(__dirname, "lab") + sep;
const { resolveRequest } = config.resolver;
config.resolver.resolveRequest = (context, name, platform) => {
  const found = (resolveRequest ?? context.resolveRequest)(
    context,
    name,
    platform,
  );
  const from = context.originModulePath;
  if (
    found.filePath?.startsWith(lab) &&
    !from.startsWith(lab) &&
    from.startsWith(join(__dirname, "src") + sep)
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
