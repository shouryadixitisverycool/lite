// @react-native/jest-preset replaces useColorScheme with a plain jest.fn(),
// which calls no React hooks and hides Rules of Hooks crashes when a component
// using useRoomColors is called as a plain function (see #36).
jest.unmock("react-native/Libraries/Utilities/useColorScheme");

require("react-native-gesture-handler/jestSetup");
// Gestures run on the JS thread here. expo-router's testing library mocks
// Reanimated as an empty object, which gesture-handler can't use.
jest.mock(
  "react-native-gesture-handler/lib/module/handlers/gestures/reanimatedWrapper",
  () => ({ Reanimated: undefined, Worklets: undefined }),
);

// Render tests run without a GL context, like a phone whose GPU can't draw the
// bodies. Every control has to work without them.
jest.mock("expo-gl", () => ({ GLView: () => null }));
jest.mock("@/ui/fonts", () => ({ useFontsReady: () => true }));

jest.mock("react-native-safe-area-context", () => {
  const mock = require("react-native-safe-area-context/jest/mock");
  return mock.default ?? mock;
});

// What the phone keeps, reset per test by src/test-app.ts.
global.mockPhone = {
  db: null,
  secure: new Map(),
  kv: new Map(),
  picked: null,
};

jest.mock("expo-sqlite", () => ({
  openDatabaseAsync: async () => {
    if (!global.mockPhone.db) throw new Error("test database not initialized");
    const { fakeExpoDatabase } = require("@/data/fake-expo-database");
    return fakeExpoDatabase(global.mockPhone.db);
  },
}));

jest.mock("expo-sqlite/kv-store", () => ({
  __esModule: true,
  default: {
    getItem: async (key) => global.mockPhone.kv.get(key) ?? null,
    setItem: async (key, value) => {
      global.mockPhone.kv.set(key, value);
    },
    removeItem: async (key) => {
      global.mockPhone.kv.delete(key);
    },
  },
}));

jest.mock("expo-secure-store", () => ({
  getItemAsync: async (key) => global.mockPhone.secure.get(key) ?? null,
  setItemAsync: async (key, value) => {
    global.mockPhone.secure.set(key, value);
  },
  deleteItemAsync: async (key) => {
    global.mockPhone.secure.delete(key);
  },
}));

jest.mock("expo-crypto", () => ({
  getRandomBytes: (count) =>
    new Uint8Array(require("node:crypto").randomBytes(count)),
}));

jest.mock("expo-haptics", () => ({
  AndroidHaptics: new Proxy({}, { get: (_, name) => name }),
  ImpactFeedbackStyle: new Proxy({}, { get: (_, name) => name }),
  NotificationFeedbackType: new Proxy({}, { get: (_, name) => name }),
  performAndroidHapticsAsync: jest.fn(async () => {}),
  notificationAsync: jest.fn(async () => {}),
  impactAsync: jest.fn(async () => {}),
  selectionAsync: jest.fn(async () => {}),
}));

// The picker returns a cache file URI, and expo-file-system reads it.
jest.mock("expo-document-picker", () => ({
  getDocumentAsync: async () => {
    const file = global.mockPhone.picked;
    return file
      ? {
          canceled: false,
          assets: [
            { name: file.name, uri: `file:///${file.name}`, lastModified: 0 },
          ],
        }
      : { canceled: true, assets: null };
  },
}));
jest.mock("expo-file-system", () => ({
  File: class {
    async text() {
      return global.mockPhone.picked.text;
    }
  },
}));

// The try-out app always starts on its sample account. The other tests sign in
// to a made-up server instead, like the normal app. src/data/try-out.render.test.tsx
// puts the real ones back.
jest.mock("@/data/preview-bootstrap", () => ({
  bootstrapWebPreview: async () => null,
}));
jest.mock("@/settings/preview", () => ({
  previewAccountApi: () => null,
  seedSettingsPreview: async () => false,
}));
