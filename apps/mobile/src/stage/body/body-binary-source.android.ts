// Copied into android/app/src/main/assets/stage/body.bin by
// withApkSizeOptimizations and read on demand via expo/fetch's
// OkHttpFileUrlInterceptor (which streams straight from AssetManager).
const ANDROID_MESH_ASSET_URI = "file:///android_asset/stage/body.bin";

export async function readBodyBinaryAsset(): Promise<Uint8Array> {
  const response = await fetch(ANDROID_MESH_ASSET_URI);
  if (!response.ok) {
    throw new Error(`Could not read 3D body mesh asset (${response.status}).`);
  }
  return new Uint8Array(await response.arrayBuffer());
}
