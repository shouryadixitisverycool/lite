export { type ConfirmOptions, confirmAction } from "@/ui/question";

/** Tells the user something happened, with one OK button. react-native-web's Alert does nothing, so the browser's own stands in. */
export function notify(title: string, message?: string): void {
  if (typeof window !== "undefined")
    window.alert(message ? `${title}\n\n${message}` : title);
}
