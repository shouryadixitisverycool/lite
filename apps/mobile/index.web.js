// Skia draws the space on web through CanvasKit, which has to load before any
// module that uses it. The wasm comes from the package, not a CDN.
import { LoadSkiaWeb } from "@shopify/react-native-skia/lib/module/web";
import canvasKit from "canvaskit-wasm/bin/full/canvaskit.wasm";

const uri = typeof canvasKit === "string" ? canvasKit : canvasKit.uri;

// `require`, so the app is evaluated only after CanvasKit is on the global.
LoadSkiaWeb({ locateFile: () => uri }).then(() => {
  require("expo-router/entry");
});
