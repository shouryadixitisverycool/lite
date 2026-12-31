import { Icon } from "@/ui/icon";
import { Pressable } from "@/ui/pressable";
import { themedStyles } from "@/ui/theme";

/** The exercise menu's round bin. A popover's smaller one is `RoundButton`. */
export function BinButton(props: { spoken: string; onPress: () => void }) {
  const styles = useStyles();
  return (
    <Pressable
      haptic="tap"
      onPress={props.onPress}
      accessibilityRole="button"
      accessibilityLabel={props.spoken}
      style={styles.button}
    >
      <Icon name="delete" />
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
}));
