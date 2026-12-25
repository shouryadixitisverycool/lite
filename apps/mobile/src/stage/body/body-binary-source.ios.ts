import { Image } from "react-native";

// Metro resolves this module on iOS (Android uses body-binary-source.android.ts
// and web uses body-binary-source.web.ts), so Android does not pack a second
// copy into res/raw/.
const asset: number = require("../../../assets/stage/body.bin");

export async function readBodyBinaryAsset(): Promise<Uint8Array> {
  const resolved = Image.resolveAssetSource(asset);
  if (!resolved?.uri) {
    throw new Error("Could not resolve 3D body mesh asset URI.");
  }
  const response = await fetch(resolved.uri);
  if (!response.ok) {
    throw new Error(`Could not read 3D body mesh asset (${response.status}).`);
  }
  return new Uint8Array(await response.arrayBuffer());
}
