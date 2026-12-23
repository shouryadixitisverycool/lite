// @react-native/jest-preset replaces useColorScheme with a plain jest.fn(),
// which calls no React hooks and hides Rules of Hooks crashes when a component
// using themedStyles or useColors is called as a plain function (see #36).
jest.unmock("react-native/Libraries/Utilities/useColorScheme");

jest.mock("react-native-safe-area-context", () => {
  const mock = require("react-native-safe-area-context/jest/mock");
  return mock.default ?? mock;
});

// The router's testing library swaps Reanimated for a mock whose shared values
// never change, so no spring, reaction or zoom would do anything. The app gets
// the real one, and this keeps the rest of what that file sets up.
jest.mock("expo-router/build/testing-library/mocks", () => ({}));
jest.mock("expo-linking", () => ({
  ...jest.requireActual("expo-linking"),
  createURL: (path) => `yourscheme://${path}`,
  resolveScheme: () => "yourscheme",
  addEventListener: () => ({ remove() {} }),
}));
// Both run their JS builds (jest.resolver.cjs). Gesture handler asks for the
// UI thread's holder, and there isn't one here.
jest.mock("react-native-worklets", () => ({
  ...jest.requireActual("react-native-worklets"),
  getUIRuntimeHolder: undefined,
}));
// Its CSS engine is native only, and the app doesn't use it.
jest.mock("react-native-reanimated/src/initializers", () => ({
  initializeReanimatedModule() {},
}));
// Its JS build plays entrances and exits on DOM nodes.
jest.mock(
  "react-native-reanimated/lib/module/layoutReanimation/web/animationsManager",
  () => ({
    startWebLayoutAnimation() {},
    tryActivateLayoutTransition() {},
  }),
);
// React Native's preset defines `window`, which Reanimated takes for a browser
// and then looks for a document. It checks once, while loading.
const { window } = globalThis;
delete globalThis.window;
// Reanimated looks for this to know it's under test.
globalThis.jest = jest;
require("react-native-gesture-handler/jestSetup");
require("react-native-reanimated");
globalThis.window = window;

// Animated styles skip React, so `style` in the tree stays as first rendered.
// Tests ask it what's visible, so this adds a style that reads the values
// Reanimated records for tests.
{
  const {
    PropsFilter,
  } = require("react-native-reanimated/lib/module/createAnimatedComponent/PropsFilter");
  const filter = PropsFilter.prototype.filterNonAnimatedProps;
  PropsFilter.prototype.filterNonAnimatedProps = function (component) {
    const props = filter.call(this, component);
    const animated = [component.props.style]
      .flat(Number.POSITIVE_INFINITY)
      .map((s) => s?.jestAnimatedValues)
      .filter(Boolean);
    if (animated.length === 0) return props;
    const now = () =>
      Object.assign({}, ...animated.map((v) => v.current?.value));
    const live = new Proxy(
      {},
      {
        get: (_, key) => now()[key],
        has: (_, key) => key in now(),
        ownKeys: () => Reflect.ownKeys(now()),
        getOwnPropertyDescriptor: (_, key) =>
          key in now()
            ? { value: now()[key], enumerable: true, configurable: true }
            : undefined,
      },
    );
    props.style = [props.style, live];
    return props;
  };
}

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

// This build fills itself with made-up data and signs in. The tests bring their
// own data and server, so they start as the real app does. The try-out's own
// test turns this off.
jest.mock("@/data/preview-bootstrap", () => ({
  bootstrapWebPreview: async () => null,
}));
jest.mock("@/settings/preview", () => ({
  previewAccountApi: () => null,
  seedSettingsPreview: async () => false,
}));
