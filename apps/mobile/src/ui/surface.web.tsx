import { View } from "react-native";
import type { SurfaceProps } from "./surface";
import { themedStyles } from "./theme";

export function Surface({ children }: SurfaceProps) {
  const styles = useStyles();
  return <View style={styles.surface}>{children}</View>;
}

const useStyles = themedStyles((c) => ({
  surface: { borderRadius: 12, padding: 16, backgroundColor: c.surface },
}));
