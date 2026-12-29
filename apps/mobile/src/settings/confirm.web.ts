import type { ConfirmOptions } from "./confirm";

export type { ConfirmOptions } from "./confirm";

// react-native-web's Alert.alert does nothing, so the browser's own dialogs stand in.

/** Asks before doing something hard to undo. Resolves true when the user goes ahead. */
export function confirmAction(options: ConfirmOptions): Promise<boolean> {
  if (typeof window === "undefined") return Promise.resolve(false);
  return Promise.resolve(
    window.confirm(`${options.title}\n\n${options.message}`),
  );
}

/** Tells the user something happened, with one OK button. */
export function notify(title: string, message?: string): void {
  if (typeof window !== "undefined")
    window.alert(message ? `${title}\n\n${message}` : title);
}
