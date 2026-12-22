// @react-native/jest-preset replaces useColorScheme with a plain jest.fn(),
// which calls no React hooks and hides Rules of Hooks crashes when a component
// using themedStyles or useColors is called as a plain function (see #36).
jest.unmock("react-native/Libraries/Utilities/useColorScheme");

jest.mock("react-native-safe-area-context", () => {
  const mock = require("react-native-safe-area-context/jest/mock");
  return mock.default ?? mock;
});

// React Native's preset defines `window`, which Reanimated takes for a browser
// and then looks for a document. It checks once, while loading.
const { window } = globalThis;
delete globalThis.window;
// The router's testing library replaces Reanimated with a mock whose shared
// values never change, or with {} if that fails. Let it, then put the real one
// back, so springs and reactions work. Worklets runs its JS build (the
// resolver in jest.config.cjs).
require("expo-router/build/testing-library/mocks");
jest.mock("react-native-worklets", () => ({
  ...jest.requireActual("react-native-worklets"),
  // Gesture handler asks for the UI thread's holder. There isn't one here.
  getUIRuntimeHolder: undefined,
}));
// Its CSS engine is native only, and the app doesn't use it.
jest.mock("react-native-reanimated/src/initializers", () => ({
  initializeReanimatedModule() {},
}));
jest.mock("react-native-reanimated", () =>
  jest.requireActual("react-native-reanimated"),
);
require("react-native-reanimated");
globalThis.window = window;

// Pictures aren't drawn in tests. What they show also has a label, and tests
// read that.
jest.mock("@shopify/react-native-skia", () => {
  const { View } = require("react-native");
  const any = new Proxy(function skia() {}, {
    get: (_, key) => (key === Symbol.toPrimitive ? () => 0 : any),
    apply: () => any,
  });
  return {
    Canvas: View,
    Picture: () => null,
    createPicture: () => null,
    useFont: () => null,
    Skia: any,
    PaintStyle: { Fill: 0, Stroke: 1 },
    BlurStyle: { Normal: 0 },
  };
});
