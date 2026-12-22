import { Alert } from "react-native";
import { askQuestion, canShowDialogs, tell } from "@/iron/sheet";

export interface ConfirmOptions {
  title: string;
  /** Only what's needed to avoid a mistake. */
  message?: string;
  /** The button that goes ahead, like "Revoke". */
  confirm: string;
  /** Can't be undone, so the answer has to be held down. */
  destructive?: boolean;
  /** The way out. "Keep" when left out. */
  cancel?: string;
}

/** Asks before doing something hard to undo. Resolves true when the user goes ahead. */
export function confirmAction(options: ConfirmOptions): Promise<boolean> {
  if (canShowDialogs()) return askQuestion(options);
  // Before the app's own dialogs are up, the system's stand in.
  return new Promise((resolve) =>
    Alert.alert(
      options.title,
      options.message,
      [
        {
          text: options.cancel ?? "Keep",
          style: "cancel",
          onPress: () => resolve(false),
        },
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

/** Tells the user something went wrong. */
export function notify(title: string, message = ""): void {
  if (canShowDialogs()) tell(title, message);
  else Alert.alert(title, message);
}

/** Tells the user something worked, when nothing on screen shows it. */
export function notifyDone(title: string, message = ""): void {
  if (canShowDialogs()) tell(title, message, true);
  else Alert.alert(title, message);
}
