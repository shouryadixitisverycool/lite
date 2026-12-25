const { withGradleProperties } = require("expo/config-plugins");

// Defaults for local and low-memory Android builds. CI and remote builders can
// still override reactNativeArchitectures on the command line (-PreactNativeArchitectures=...).
const GRADLE_BUILD_DEFAULTS = [
  // Drop obsolete 32-bit ABIs (armeabi-v7a, x86) so local builds compile half
  // as much native C++ while still working on 64-bit phones and x86_64 emulators.
  ["reactNativeArchitectures", "arm64-v8a,x86_64"],
  // Run Kotlin compilation inside the Gradle JVM instead of spawning a second
  // compiler daemon JVM, cutting peak memory usage on 4 GB build environments.
  ["kotlin.compiler.execution.strategy", "in-process"],
  // Enable Gradle's local build cache by default across local rebuilds.
  ["org.gradle.caching", "true"],
];

/**
 * Sets or updates the Gradle build defaults idempotently.
 *
 * @param {Array<{type: string, key?: string, value?: string}>} properties
 */
function applyGradleBuildDefaults(properties) {
  const next = properties.slice();
  for (const [key, value] of GRADLE_BUILD_DEFAULTS) {
    const idx = next.findIndex(
      (item) => item.type === "property" && item.key === key,
    );
    if (idx >= 0) {
      next[idx] = { ...next[idx], value };
    } else {
      next.push({ type: "property", key, value });
    }
  }
  return next;
}

function withGradleBuildDefaults(config) {
  return withGradleProperties(config, (modConfig) => {
    modConfig.modResults = applyGradleBuildDefaults(modConfig.modResults);
    return modConfig;
  });
}

withGradleBuildDefaults.applyGradleBuildDefaults = applyGradleBuildDefaults;
withGradleBuildDefaults.GRADLE_BUILD_DEFAULTS = GRADLE_BUILD_DEFAULTS;

module.exports = withGradleBuildDefaults;
