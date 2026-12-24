import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { expect, it } from "vitest";

const require = createRequire(import.meta.url);

// patches/expo@58.1.3.patch drops zstd-kmp (732 KB native .so) from expo/fetch
// while keeping gzip and brotli. The Lite server only compresses with gzip.
// Drop this patch if Expo makes zstd support optional.
it("patches expo to drop zstd-kmp while keeping gzip and brotli", () => {
  const expoAndroid = path.join(
    path.dirname(require.resolve("expo/package.json")),
    "android",
  );
  const gradle = fs.readFileSync(
    path.join(expoAndroid, "build.gradle"),
    "utf8",
  );
  const interceptor = fs.readFileSync(
    path.join(
      expoAndroid,
      "src",
      "main",
      "java",
      "expo",
      "modules",
      "fetch",
      "TransparentCompressionInterceptor.kt",
    ),
    "utf8",
  );
  expect(gradle).not.toContain("zstd-kmp");
  expect(interceptor).toContain('"br, gzip"');
  expect(interceptor).not.toContain("zstdDecompress");
});
