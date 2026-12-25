import { describe, expect, it } from "vitest";
import appConfig from "../app.json";
import withGradleBuildDefaults from "./withGradleBuildDefaults.js";

const { applyGradleBuildDefaults } = withGradleBuildDefaults;

describe("withGradleBuildDefaults", () => {
  it("is registered in app.json plugins", () => {
    expect(appConfig.expo.plugins).toContain(
      "./plugins/withGradleBuildDefaults",
    );
  });

  it("sets and updates Gradle build defaults idempotently", () => {
    const start = [
      { type: "comment", value: "# org.gradle.caching=true" },
      { type: "empty" },
      {
        type: "property",
        key: "reactNativeArchitectures",
        value: "armeabi-v7a,arm64-v8a,x86,x86_64",
      },
      {
        type: "property",
        key: "reactNativeArchitectures",
        value: "x86",
      },
      { type: "property", key: "org.gradle.parallel", value: "true" },
    ];
    const once = applyGradleBuildDefaults(start);
    const props = once.filter((p) => p.type === "property");
    const map = Object.fromEntries(props.map((p) => [p.key, p.value]));
    expect(
      props.filter((p) => p.key === "reactNativeArchitectures"),
    ).toHaveLength(1);
    expect(once[0]).toEqual({
      type: "comment",
      value: "# org.gradle.caching=true",
    });
    expect(once[1]).toEqual({ type: "empty" });
    expect(map.reactNativeArchitectures).toBe("arm64-v8a,x86_64");
    expect(map["kotlin.compiler.execution.strategy"]).toBe("in-process");
    expect(map["org.gradle.caching"]).toBe("true");
    expect(map["org.gradle.parallel"]).toBe("true");
    expect(applyGradleBuildDefaults(once)).toEqual(once);
  });
});
