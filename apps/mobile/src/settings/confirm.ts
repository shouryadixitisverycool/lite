import { Alert } from "react-native";

export { type ConfirmOptions, confirmAction } from "@/ui/question";

/** Tells the user something happened, with one OK button. */
export function notify(title: string, message?: string): void {
  Alert.alert(title, message);
}
