import { describe, expect, it } from "vitest";
import withReleaseSigning from "./withReleaseSigning.js";

const { addReleaseSigning } = withReleaseSigning;

const SAMPLE_GRADLE = `android {
    signingConfigs {
        debug {
            storeFile file('debug.keystore')
            storePassword 'android'
            keyAlias 'androiddebugkey'
            keyPassword 'android'
        }
    }
    buildTypes {
        debug {
            signingConfig signingConfigs.debug
        }
        release {
            // Caution! In production, you need to generate your own keystore file.
            signingConfig signingConfigs.debug
            minifyEnabled enableMinifyInReleaseBuilds
        }
    }
}
`;

describe("withReleaseSigning", () => {
  it("adds release signingConfig and preserves debug buildType signing", () => {
    const out = addReleaseSigning(SAMPLE_GRADLE);

    expect(out).toContain("LITE_RELEASE_STORE_FILE");
    expect(out).toContain("LITE_RELEASE_STORE_PASSWORD");
    expect(out).toContain("LITE_RELEASE_KEY_ALIAS");
    expect(out).toContain("LITE_RELEASE_KEY_PASSWORD");
    expect(out).toContain(
      "signingConfig signingConfigs.findByName('release') ?: signingConfigs.debug",
    );
    // debug buildType must still use signingConfigs.debug
    expect(out).toMatch(
      /buildTypes\s*\{\s*debug\s*\{\s*signingConfig signingConfigs\.debug\s*\}/,
    );
  });

  it("is idempotent when run twice", () => {
    const once = addReleaseSigning(SAMPLE_GRADLE);
    const twice = addReleaseSigning(once);
    expect(twice).toBe(once);
  });

  it("throws if signingConfigs.debug is missing", () => {
    expect(() => addReleaseSigning("android {}")).toThrow(
      /signingConfigs\.debug/,
    );
  });

  it("throws if buildTypes.release signingConfig is missing", () => {
    const withoutRelease = `android {
    signingConfigs {
        debug {
            storeFile file('debug.keystore')
        }
    }
    buildTypes {
        debug {
            signingConfig signingConfigs.debug
        }
    }
}`;
    expect(() => addReleaseSigning(withoutRelease)).toThrow(
      /buildTypes\.release/,
    );
  });
});
