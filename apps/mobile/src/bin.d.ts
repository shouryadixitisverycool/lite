declare module "*.bin" {
  const asset: string | number | { uri: string };
  export default asset;
}
