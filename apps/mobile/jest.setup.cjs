// @react-native/jest-preset replaces useColorScheme with a plain jest.fn(),
// which calls no React hooks and hides Rules of Hooks crashes when a component
// using themedStyles or useColors is called as a plain function (see #36).
jest.unmock("react-native/Libraries/Utilities/useColorScheme");

jest.mock("react-native-safe-area-context", () => {
  const mock = require("react-native-safe-area-context/jest/mock");
  return mock.default ?? mock;
});

// RNGH v3's createGestureController only invokes jsEventHandler on update(),
// skipping animatedEventHandler when a gesture uses Animated.event (useAnimated: true).
// Remove this wrapper if upstream react-native-gesture-handler starts dispatching
// animatedEventHandler from createGestureController.update().
jest.mock("react-native-gesture-handler/jest-utils", () => {
  const actual = jest.requireActual("react-native-gesture-handler/jest-utils");
  return {
    ...actual,
    createGestureController: (target) => {
      const controller = actual.createGestureController(target);
      const originalUpdate = controller.update.bind(controller);
      controller.update = (event = {}) => {
        originalUpdate(event);
        const gesture =
          typeof target === "string"
            ? actual.getByGestureTestId(target)
            : target;
        const handler = gesture?.detectorCallbacks?.animatedEventHandler;
        if (!handler || gesture?.config?.enabled === false) return;
        const fn =
          typeof handler === "function" ? handler : handler.__getHandler?.();
        fn?.({
          nativeEvent: {
            handlerTag: gesture.handlerTag,
            state: 4,
            handlerData: {
              x: 0,
              y: 0,
              absoluteX: 0,
              absoluteY: 0,
              translationX: 0,
              translationY: 0,
              velocityX: 0,
              velocityY: 0,
              numberOfPointers: 1,
              ...event,
            },
          },
        });
      };
      return controller;
    },
  };
});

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
