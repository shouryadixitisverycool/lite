const { withAppBuildGradle } = require("expo/config-plugins");

const RELEASE_SIGNING_PROPS = [
  "LITE_RELEASE_STORE_FILE",
  "LITE_RELEASE_STORE_PASSWORD",
  "LITE_RELEASE_KEY_ALIAS",
  "LITE_RELEASE_KEY_PASSWORD",
];

const SIGNING_CONFIGS_DEBUG_BLOCK =
  /(signingConfigs\s*\{[\s\S]*?debug\s*\{[\s\S]*?\n\s*\})/;

const RELEASE_BUILD_TYPE_SIGNING =
  /(buildTypes\s*\{[\s\S]*?release\s*\{[\s\S]*?)signingConfig\s+signingConfigs\.debug/;

const RELEASE_SIGNING_BLOCK = `
        def releaseSigningProps = [
            'LITE_RELEASE_STORE_FILE',
            'LITE_RELEASE_STORE_PASSWORD',
            'LITE_RELEASE_KEY_ALIAS',
            'LITE_RELEASE_KEY_PASSWORD',
        ]
        def presentReleaseSigningProps = releaseSigningProps.findAll {
            def v = findProperty(it)
            v != null && !v.toString().isEmpty()
        }
        if (!presentReleaseSigningProps.isEmpty()) {
            if (presentReleaseSigningProps.size() != releaseSigningProps.size()) {
                def missing = releaseSigningProps - presentReleaseSigningProps
                throw new GradleException("Incomplete release signing configuration; missing Gradle properties: \${missing.join(', ')}")
            }
            def releaseStore = file(findProperty('LITE_RELEASE_STORE_FILE'))
            if (!releaseStore.isFile()) {
                throw new GradleException("Release keystore file not found: \${releaseStore.absolutePath}")
            }
            release {
                storeFile releaseStore
                storePassword findProperty('LITE_RELEASE_STORE_PASSWORD').toString()
                keyAlias findProperty('LITE_RELEASE_KEY_ALIAS').toString()
                keyPassword findProperty('LITE_RELEASE_KEY_PASSWORD').toString()
            }
        }`;

/**
 * Patch Android app/build.gradle so release builds sign with a keystore
 * provided via Gradle properties (or ORG_GRADLE_PROJECT_* env vars) and fall
 * back to the debug keystore when none are set. The generated file is
 * identical regardless of whether signing secrets exist at prebuild time.
 *
 * @param {string} contents
 * @returns {string}
 */
function addReleaseSigning(contents) {
  if (contents.includes("LITE_RELEASE_STORE_FILE")) {
    return contents;
  }

  if (!SIGNING_CONFIGS_DEBUG_BLOCK.test(contents)) {
    throw new Error(
      "withReleaseSigning: could not find signingConfigs.debug block in android/app/build.gradle",
    );
  }
  if (!RELEASE_BUILD_TYPE_SIGNING.test(contents)) {
    throw new Error(
      "withReleaseSigning: could not find buildTypes.release signingConfig in android/app/build.gradle",
    );
  }

  let updated = contents.replace(
    SIGNING_CONFIGS_DEBUG_BLOCK,
    `$1${RELEASE_SIGNING_BLOCK}`,
  );
  updated = updated.replace(
    RELEASE_BUILD_TYPE_SIGNING,
    "$1signingConfig signingConfigs.findByName('release') ?: signingConfigs.debug",
  );
  return updated;
}

function withReleaseSigning(config) {
  return withAppBuildGradle(config, (modConfig) => {
    if (modConfig.modResults.language !== "groovy") {
      throw new Error(
        `withReleaseSigning: expected groovy build.gradle, got ${modConfig.modResults.language}`,
      );
    }
    modConfig.modResults.contents = addReleaseSigning(
      modConfig.modResults.contents,
    );
    return modConfig;
  });
}

withReleaseSigning.addReleaseSigning = addReleaseSigning;
withReleaseSigning.RELEASE_SIGNING_PROPS = RELEASE_SIGNING_PROPS;

module.exports = withReleaseSigning;
