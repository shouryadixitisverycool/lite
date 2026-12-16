import { StyleSheet, View } from "react-native";
import type { SurfaceProps } from "./surface";

export function Surface({ children }: SurfaceProps) {
  return <View style={styles.surface}>{children}</View>;
}

const styles = StyleSheet.create({
  surface: { borderRadius: 16, padding: 16, backgroundColor: "#FFFFFF" },
});
