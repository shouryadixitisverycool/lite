import { View } from "react-native";
import { Pressable } from "@/ui/pressable";
import { themedStyles } from "@/ui/theme";

/** Drawn here because the app's icon font has no bin. The app version adds Material's `delete` to the font. */
export function BinButton(props: {
  spoken: string;
  small?: boolean;
  onPress: () => void;
}) {
  const styles = useStyles();
  return (
    <Pressable
      haptic="tap"
      onPress={props.onPress}
      accessibilityRole="button"
      accessibilityLabel={props.spoken}
      style={[styles.button, props.small && styles.small]}
    >
      <View style={styles.handle} />
      <View style={styles.lid} />
      <View style={styles.can}>
        <View style={styles.rib} />
        <View style={styles.rib} />
      </View>
    </Pressable>
  );
}

const useStyles = themedStyles((c) => ({
  button: {
    width: 56,
    height: 56,
    borderRadius: 28,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: c.secondary,
  },
  small: { width: 48, height: 48 },
  handle: { width: 6, height: 2, backgroundColor: c.text },
  lid: { width: 16, height: 2, backgroundColor: c.text },
  can: {
    width: 13,
    height: 14,
    marginTop: 1,
    borderWidth: 2,
    borderTopWidth: 0,
    borderBottomLeftRadius: 2,
    borderBottomRightRadius: 2,
    borderColor: c.text,
    flexDirection: "row",
    justifyContent: "center",
    gap: 2,
    paddingTop: 1,
  },
  rib: { width: 1.5, height: 8, backgroundColor: c.text },
}));
