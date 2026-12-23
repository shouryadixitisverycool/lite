import { expect, it } from "vitest";
import withGlKeepRules from "./withGlKeepRules.js";

const { addGlKeepRules } = withGlKeepRules;

it("keeps expo-gl in release builds, after the rules already there", () => {
  const once = addGlKeepRules("-keep class a.b { *; }\n");
  expect(once).toMatch(/^-keep class a\.b \{ \*; \}\n/);
  expect(once).toContain("\n-keep class expo.modules.gl.** { *; }\n");
  expect(addGlKeepRules(once)).toBe(once);
});
