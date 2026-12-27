const { getDefaultConfig } = require("expo/metro-config");
const { basePath } = require("./demo.config.json");

const config = getDefaultConfig(__dirname);
config.resolver.assetExts.push("wasm", "bin");

// Key the Metro transform cache by demo/preview mode and demo basePath so
// switching modes never serves stale modules and build-demo can skip --clear.
const demo = process.env.EXPO_PUBLIC_DEMO === "1" ? `1:${basePath}` : "0";
const preview = (process.env.EXPO_PUBLIC_WEB_PREVIEW ?? "")
  .trim()
  .toLowerCase();
config.cacheVersion = `${config.cacheVersion ?? "1"}:demo=${demo}:preview=${preview}`;

module.exports = config;
