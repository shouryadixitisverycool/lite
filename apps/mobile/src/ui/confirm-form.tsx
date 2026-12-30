import type { ComponentProps } from "react";
import { View } from "react-native";
import { Button } from "./button";
import type { PressHaptic } from "./pressable";
import { Text, themedStyles } from "./theme";

/** What every yes or no question looks like inside a sheet. */
export function ConfirmForm({
  title,
  titleRef,
  message,
  confirmLabel,
  destructive = true,
  busy = false,
  haptic = "tap",
  onConfirm,
  onClose,
}: {
  title: string;
  /** To move a screen reader to the title. */
  titleRef?: ComponentProps<typeof Text>["ref"];
  message?: string | undefined;
  confirmLabel: string;
  destructive?: boolean;
  busy?: boolean;
  /** `none` when what it does plays its own. */
  haptic?: PressHaptic | undefined;
  onConfirm: () => void;
  onClose: () => void;
}) {
  const styles = useStyles();
  return (
    <View style={styles.form}>
      <Text ref={titleRef} role="heading" accessibilityRole="header">
        {title}
      </Text>
      {message !== undefined && <Text style={styles.message}>{message}</Text>}
      <View style={styles.buttons}>
        <Button label="Cancel" kind="plain" onPress={onClose} />
        <Button
          label={confirmLabel}
          kind={destructive ? "danger" : "primary"}
          busy={busy}
          haptic={haptic}
          onPress={onConfirm}
        />
      </View>
    </View>
  );
}

const useStyles = themedStyles((c) => ({
  form: { gap: 12 },
  message: {
    fontSize: 16,
    lineHeight: 22,
    color: c.muted,
    paddingBottom: 8,
  },
  // Large text puts the buttons under each other.
  buttons: {
    flexDirection: "row",
    flexWrap: "wrap",
    justifyContent: "flex-end",
    gap: 8,
  },
}));
