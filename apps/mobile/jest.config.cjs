/** @type {import("jest").Config} */
module.exports = {
  preset: "jest-expo/android",
  testMatch: ["<rootDir>/src/**/*.render.test.tsx"],
  setupFilesAfterEnv: ["<rootDir>/jest.setup.cjs"],
  cacheDirectory: "<rootDir>/.jest-cache",
  // jest-expo's default pattern negates `.pnpm`, which makes Babel transform every CJS dependency in pnpm's store.
  // Require `.pnpm/` only on the outer segment so only RN/Expo/navigation packages are transformed.
  transformIgnorePatterns: [
    "/node_modules/(?!(\\.pnpm/|(jest-)?react-native|@react-native|@react-native-community|expo|@expo|@expo-google-fonts|react-navigation|@react-navigation|standard-navigation))",
    "/node_modules/react-native-reanimated/plugin/",
    "/node_modules/@react-native/babel-preset/",
  ],
};
