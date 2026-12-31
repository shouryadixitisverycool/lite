// @react-native/jest-preset replaces useColorScheme with a plain jest.fn(),
// which calls no React hooks and hides Rules of Hooks crashes when a component
// using themedStyles or useColors is called as a plain function (see #36).
jest.unmock("react-native/Libraries/Utilities/useColorScheme");

jest.mock("react-native-safe-area-context", () => {
  const mock = require("react-native-safe-area-context/jest/mock");
  return mock.default ?? mock;
});

// Every sheet has a drag, which needs the library's own stand-in for its native side.
require("react-native-gesture-handler/jestSetup");

// The preset's TextInput mock leaves out this method of the real one.
require("react-native").TextInput.prototype.setSelection = jest.fn();

// The preset's View never answers this, and a popover opens where its button is.
require("react-native").View.prototype.measureInWindow = (done) =>
  done(0, 0, 0, 0);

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
