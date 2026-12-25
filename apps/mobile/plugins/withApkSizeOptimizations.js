const fs = require("node:fs");
const path = require("node:path");
const {
  withAppBuildGradle,
  withDangerousMod,
  withGradleProperties,
} = require("expo/config-plugins");

const GRADLE_PROPERTIES = [
  ["expo.gif.enabled", "false"],
  ["expo.webp.enabled", "false"],
  ["android.enableShrinkResourcesInReleaseBuilds", "true"],
  ["expo.sqlite.enableFTS", "false"],
];

const RESOURCE_EXCLUDES = [
  "DebugProbesKt.bin",
  "META-INF/*.version",
  "META-INF/androidx/**",
  "**/*.proto",
  "org/apache/commons/codec/language/**",
];

const KEEP_XML = `<?xml version="1.0" encoding="utf-8"?>
<resources xmlns:tools="http://schemas.android.com/tools"
  tools:keep="@drawable/push_24,@drawable/rest_timer_24,@drawable/splashscreen_logo,@drawable/rn_edit_text_material,@drawable/assets_*,@mipmap/ic_launcher*,@string/push_*,@xml/secure_store_*" />
`;

/**
 * Sets or updates the APK-size Gradle properties idempotently.
 *
 * @param {Array<{type: string, key?: string, value?: string}>} properties
 */
function applyGradleProperties(properties) {
  const next = properties.slice();
  for (const [key, value] of GRADLE_PROPERTIES) {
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

const DEFAULT_CONFIG_VERSION_NAME =
  /(defaultConfig\s*\{[\s\S]*?versionName\s+["'][^"']+["'])/;
const PACKAGING_JNI_BLOCK = /(packagingOptions\s*\{\s*\n)(\s*jniLibs\s*\{)/;

/**
 * Adds English-only resource filtering and packaging excludes to android/app/build.gradle.
 *
 * @param {string} contents
 * @returns {string}
 */
function applyAppBuildGradle(contents) {
  let updated = contents;

  if (!updated.includes('resourceConfigurations += ["en"]')) {
    if (!DEFAULT_CONFIG_VERSION_NAME.test(updated)) {
      throw new Error(
        "withApkSizeOptimizations: could not find defaultConfig.versionName in android/app/build.gradle",
      );
    }
    updated = updated.replace(
      DEFAULT_CONFIG_VERSION_NAME,
      '$1\n        resourceConfigurations += ["en"]',
    );
  }

  if (!updated.includes("DebugProbesKt.bin")) {
    if (!PACKAGING_JNI_BLOCK.test(updated)) {
      throw new Error(
        "withApkSizeOptimizations: could not find packagingOptions.jniLibs block in android/app/build.gradle",
      );
    }
    const resLines = RESOURCE_EXCLUDES.map(
      (p) => `                "${p}",`,
    ).join("\n");
    const resourcesBlock = `        resources {\n            excludes += [\n${resLines}\n            ]\n        }\n`;
    updated = updated.replace(PACKAGING_JNI_BLOCK, `$1${resourcesBlock}$2`);
  }

  return updated;
}

/**
 * Copies the packed 3D mesh asset into Android's assets/ directory so AGP
 * deflates it in the APK and expo/fetch reads it on demand via
 * file:///android_asset/stage/body.bin without bloating index.android.bundle.
 *
 * @param {string} projectRoot
 * @param {string} platformProjectRoot
 */
function copyStageMeshAsset(projectRoot, platformProjectRoot) {
  const src = path.join(projectRoot, "assets", "stage", "body.bin");
  if (!fs.existsSync(src)) {
    throw new Error(
      `withApkSizeOptimizations: missing 3D mesh asset at ${src}`,
    );
  }
  const dstDir = path.join(
    platformProjectRoot,
    "app",
    "src",
    "main",
    "assets",
    "stage",
  );
  fs.mkdirSync(dstDir, { recursive: true });
  fs.copyFileSync(src, path.join(dstDir, "body.bin"));
}

function withApkSizeOptimizations(config) {
  let next = withGradleProperties(config, (modConfig) => {
    modConfig.modResults = applyGradleProperties(modConfig.modResults);
    return modConfig;
  });

  next = withAppBuildGradle(next, (modConfig) => {
    if (modConfig.modResults.language !== "groovy") {
      throw new Error(
        `withApkSizeOptimizations: expected groovy build.gradle, got ${modConfig.modResults.language}`,
      );
    }
    modConfig.modResults.contents = applyAppBuildGradle(
      modConfig.modResults.contents,
    );
    return modConfig;
  });

  next = withDangerousMod(next, [
    "android",
    (modConfig) => {
      const rawDir = path.join(
        modConfig.modRequest.platformProjectRoot,
        "app",
        "src",
        "main",
        "res",
        "raw",
      );
      fs.mkdirSync(rawDir, { recursive: true });
      fs.writeFileSync(path.join(rawDir, "lite_keep.xml"), KEEP_XML);
      copyStageMeshAsset(
        modConfig.modRequest.projectRoot,
        modConfig.modRequest.platformProjectRoot,
      );
      return modConfig;
    },
  ]);

  return next;
}

withApkSizeOptimizations.applyGradleProperties = applyGradleProperties;
withApkSizeOptimizations.applyAppBuildGradle = applyAppBuildGradle;
withApkSizeOptimizations.copyStageMeshAsset = copyStageMeshAsset;
withApkSizeOptimizations.KEEP_XML = KEEP_XML;

module.exports = withApkSizeOptimizations;
