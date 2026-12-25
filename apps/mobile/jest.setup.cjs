// @react-native/jest-preset replaces useColorScheme with a plain jest.fn(),
// which calls no React hooks and hides Rules of Hooks crashes when a component
// using themedStyles or useColors is called as a plain function (see #36).
jest.unmock("react-native/Libraries/Utilities/useColorScheme");

jest.mock("react-native-safe-area-context", () => {
  const mock = require("react-native-safe-area-context/jest/mock");
  return mock.default ?? mock;
});

// Run the app's gestures and animations in tests. expo-router's testing library
// swaps Reanimated for a mock whose shared values never update. Jest keeps the
// first copy it loads, so loading the real one here wins.
jest.mock("react-native-worklets", () =>
  require("react-native-worklets/src/mock"),
);
jest.mock("react-native-reanimated", () => ({
  __esModule: true,
  ...jest.requireActual("react-native-reanimated"),
  // The one call here with no Jest version. It only logs a warning.
  scrollTo: jest.fn(),
}));
require("react-native-reanimated");

// Seed the 3D body mesh asset from disk so render tests don't need Android's AssetManager.
const fs = require("node:fs");
const path = require("node:path");
const { seedBodyBinary } = require("./src/stage/body/body-binary");
seedBodyBinary(
  new Uint8Array(
    fs.readFileSync(path.join(__dirname, "assets", "stage", "body.bin")),
  ),
);

// Each test brings its own database, and the app keeps the first one it opens.
beforeEach(() => require("@/data/local-db").forgetLocalDb());
