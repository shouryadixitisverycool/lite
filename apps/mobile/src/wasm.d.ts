declare module "*.wasm" {
  const asset: string | number | { uri: string };
  export default asset;
}
