const fs = require("node:fs");
const path = require("node:path");
const { withDangerousMod } = require("expo/config-plugins");

const RULES = `
# expo-gl ships no rules of its own. Expo creates GLView by reflection, and its
# keep rules only cover views that extend ExpoView. GLView extends TextureView,
# so release builds dropped its constructor and crashed on launch.
-keep class expo.modules.gl.** { *; }
`;

/**
 * @param {string} contents
 * @returns {string}
 */
function addGlKeepRules(contents) {
  if (contents.includes("-keep class expo.modules.gl.**")) return contents;
  return `${contents.trimEnd()}\n${RULES}`;
}

function withGlKeepRules(config) {
  return withDangerousMod(config, [
    "android",
    (modConfig) => {
      const file = path.join(
        modConfig.modRequest.platformProjectRoot,
        "app",
        "proguard-rules.pro",
      );
      fs.writeFileSync(file, addGlKeepRules(fs.readFileSync(file, "utf8")));
      return modConfig;
    },
  ]);
}

withGlKeepRules.addGlKeepRules = addGlKeepRules;

module.exports = withGlKeepRules;
