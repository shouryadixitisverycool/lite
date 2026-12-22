/** @type {import("jest").Config} */
module.exports = {
  // Targets Android so the smoke test exercises Android-specific modules
  // (rest-notification.android.ts, haptic.android.ts).
  preset: "jest-expo/android",
  testMatch: ["<rootDir>/src/**/*.render.test.tsx"],
  // jest-expo sets passWithNoTests: true; override so a broken glob fails CI.
  passWithNoTests: false,
  // renderRouter lazily transforms src/app/* and @lite/core inside the test body,
  // which can approach Jest's 5 s default on a cold cache.
  testTimeout: 30_000,
  resolver: "react-native-worklets/jest/resolver",
  setupFilesAfterEnv: ["<rootDir>/jest.setup.cjs"],
  cacheDirectory: "<rootDir>/.jest-cache",
};
