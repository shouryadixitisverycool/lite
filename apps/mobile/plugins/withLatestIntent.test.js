import { describe, expect, it } from "vitest";
import appConfig from "../app.json";
import withLatestIntent from "./withLatestIntent.js";

const { keepLatestIntent } = withLatestIntent;

const ACTIVITY = `package app.lite

class MainActivity : ReactActivity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(null)
  }
}
`;

describe("withLatestIntent", () => {
  it("is registered in app.json plugins", () => {
    expect(appConfig.expo.plugins).toContain("./plugins/withLatestIntent");
  });

  it("keeps a tapped alert's link before React Native hears of it", () => {
    const once = keepLatestIntent(ACTIVITY);
    const body = once.slice(once.indexOf("fun onNewIntent("));
    expect(body.indexOf("setIntent(intent)")).toBeGreaterThan(0);
    expect(body.indexOf("setIntent(intent)")).toBeLessThan(
      body.indexOf("super.onNewIntent(intent)"),
    );
    expect(once).toContain("override fun onCreate(");
    expect(keepLatestIntent(once)).toBe(once);
  });

  it("stops the build when MainActivity changed", () => {
    expect(() =>
      keepLatestIntent("class MainActivity : Other() {\n"),
    ).toThrow();
    expect(() =>
      keepLatestIntent(ACTIVITY.replace("fun onCreate(", "fun onNewIntent(")),
    ).toThrow();
  });
});
