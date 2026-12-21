export { useColorScheme } from "react-native";

/** No-op on native; web mirrors the active theme onto the document root. */
export function useDocumentColorScheme(
  _scheme: "light" | "dark",
  _background: string,
): void {}
