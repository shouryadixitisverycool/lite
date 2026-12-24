import { describe, expect, it } from "vitest";
import appConfig from "../app.json";
import withApkSizeOptimizations from "./withApkSizeOptimizations.js";

const { applyAppBuildGradle, applyGradleProperties, KEEP_XML } =
  withApkSizeOptimizations;

const SAMPLE_BUILD_GRADLE = `
android {
    defaultConfig {
        applicationId 'app.lite'
        versionCode 1
        versionName "1.2.0"
    }
    packagingOptions {
        jniLibs {
            def enableLegacyPackaging = findProperty('expo.useLegacyPackaging') ?: 'false'
            useLegacyPackaging enableLegacyPackaging.toBoolean()
        }
    }
}
`;

describe("withApkSizeOptimizations", () => {
  it("is registered in app.json plugins", () => {
    expect(appConfig.expo.plugins).toContain(
      "./plugins/withApkSizeOptimizations",
    );
  });

  it("sets and updates APK size Gradle properties idempotently", () => {
    const start = [
      { type: "property", key: "expo.gif.enabled", value: "true" },
      { type: "property", key: "expo.webp.enabled", value: "true" },
    ];
    const once = applyGradleProperties(start);
    const map = Object.fromEntries(once.map((p) => [p.key, p.value]));
    expect(map["expo.useLegacyPackaging"]).toBeUndefined();
    expect(map["android.enableBundleCompression"]).toBeUndefined();
    expect(map["expo.gif.enabled"]).toBe("false");
    expect(map["expo.webp.enabled"]).toBe("false");
    expect(map["android.enableShrinkResourcesInReleaseBuilds"]).toBe("true");
    expect(map["expo.sqlite.enableFTS"]).toBe("false");
    expect(map["expo.sqlite.customBuildFlags"]).toBeUndefined();
    expect(applyGradleProperties(once)).toEqual(once);
  });

  it("patches app/build.gradle with locale filter and packaging excludes idempotently", () => {
    const once = applyAppBuildGradle(SAMPLE_BUILD_GRADLE);
    expect(once).toContain('resourceConfigurations += ["en"]');
    expect(once).toContain("DebugProbesKt.bin");
    expect(once).toContain("org/apache/commons/codec/language/**");
    expect(applyAppBuildGradle(once)).toBe(once);
  });

  it("keeps notification, splash, and bundled drawable resources from shrinkResources", () => {
    expect(KEEP_XML).toContain("@drawable/push_24");
    expect(KEEP_XML).toContain("@drawable/rest_timer_24");
    expect(KEEP_XML).toContain("@drawable/splashscreen_logo");
    expect(KEEP_XML).toContain("@drawable/assets_*");
    expect(KEEP_XML).toContain("@string/push_*");
  });
});
