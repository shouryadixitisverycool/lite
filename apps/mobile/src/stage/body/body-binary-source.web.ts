import meshAsset from "../../../assets/stage/body.bin";

function resolveAssetUrl(asset: unknown): string {
  if (typeof asset === "string") return asset;
  if (
    asset !== null &&
    typeof asset === "object" &&
    "uri" in asset &&
    typeof (asset as { uri: unknown }).uri === "string"
  ) {
    return (asset as { uri: string }).uri;
  }
  throw new Error("Could not resolve 3D body mesh asset URL.");
}

export async function readBodyBinaryAsset(): Promise<Uint8Array> {
  const response = await fetch(resolveAssetUrl(meshAsset));
  if (!response.ok) {
    throw new Error(`Could not read 3D body mesh asset (${response.status}).`);
  }
  return new Uint8Array(await response.arrayBuffer());
}
