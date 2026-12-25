/** @type {import("jest").Config} */
module.exports = {
  // Targets Android so the smoke test exercises Android-specific modules
  // (rest-notification.android.ts, haptic.android.ts, number-stepper.android.tsx).
  preset: "jest-expo/android",
  // Loads Reanimated's JS version, since its native module isn't there in Jest.
  resolver: "react-native-reanimated/jest/resolver.js",
  testMatch: ["<rootDir>/src/**/*.render.test.tsx"],
  // jest-expo sets passWithNoTests: true; override so a broken glob fails CI.
  passWithNoTests: false,
  // renderRouter lazily transforms src/app/* and @lite/core inside the test body,
  // which can approach Jest's 5 s default on a cold cache.
  testTimeout: 30_000,
  setupFilesAfterEnv: ["<rootDir>/jest.setup.cjs"],
  cacheDirectory: "<rootDir>/.jest-cache",
  // CI splits the run with --shard. Without the flag these change nothing.
  testEnvironment: "<rootDir>/jest/shard-environment.cjs",
  testSequencer: "<rootDir>/jest/shard-sequencer.cjs",
};
