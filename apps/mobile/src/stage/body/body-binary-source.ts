// Platform-specific loaders live in body-binary-source.{android,ios,web}.ts.
// Tests seed the mesh buffer with seedBodyBinary() or mock this module.
export async function readBodyBinaryAsset(): Promise<Uint8Array> {
  throw new Error("3D body mesh loader is not available on this platform.");
}
