// @react-native/jest-preset replaces useColorScheme with a plain jest.fn(),
// which calls no React hooks and hides Rules of Hooks crashes when a component
// using themedStyles or useColors is called as a plain function (see #36).
jest.unmock("react-native/Libraries/Utilities/useColorScheme");

jest.mock("react-native-safe-area-context", () => {
  const mock = require("react-native-safe-area-context/jest/mock");
  return mock.default ?? mock;
});

// Each test brings its own database, and the app keeps the first one it opens.
beforeEach(() => require("@/data/local-db").forgetLocalDb());
