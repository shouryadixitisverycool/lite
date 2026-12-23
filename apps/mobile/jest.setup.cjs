// @react-native/jest-preset replaces useColorScheme with a plain jest.fn(),
// which calls no React hooks and hides Rules of Hooks crashes when a component
// using themedStyles or useColors is called as a plain function (see #36).
jest.unmock("react-native/Libraries/Utilities/useColorScheme");

jest.mock("react-native-safe-area-context", () => {
  const mock = require("react-native-safe-area-context/jest/mock");
  return mock.default ?? mock;
});

// The try-out app always opens signed in with made-up data. The tests bring their own.
jest.mock("@/data/preview-bootstrap", () => ({
  bootstrapWebPreview: async () => null,
}));
