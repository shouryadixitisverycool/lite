import { expect, it } from "vitest";
import app from "../package.json";

// Expo links a prebuilt expo-gl by default, and that has none of our patch in it.
it("builds expo-gl from source, so patches/expo-gl reaches the app", () => {
  expect(app.expo.autolinking.android.buildFromSource).toContain("expo-gl");
});
