import { Alert } from "react-native";

export interface ConfirmOptions {
  title: string;
  message: string;
  /** The button that goes ahead, like "Revoke". */
  confirm: string;
  destructive?: boolean;
}

/** Asks before doing something hard to undo. Resolves true when the user goes ahead. */
export function confirmAction(options: ConfirmOptions): Promise<boolean> {
  return new Promise((resolve) =>
    Alert.alert(
      options.title,
      options.message,
      [
        { text: "Cancel", style: "cancel", onPress: () => resolve(false) },
        {
          text: options.confirm,
          style: options.destructive ? "destructive" : "default",
          onPress: () => resolve(true),
        },
      ],
      { cancelable: true, onDismiss: () => resolve(false) },
    ),
  );
}

/** Tells the user something happened, with one OK button. */
export function notify(title: string, message?: string): void {
  Alert.alert(title, message);
}
