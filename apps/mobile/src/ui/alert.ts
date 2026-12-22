// The app's own dialogs, with the same call shape as React Native's `Alert`
// so callers only change the import. `AskHost` (space/ask.tsx) draws them.
// The system alert looks nothing like the rest of the app and does nothing
// at all on web.
export interface AlertButton {
  text: string;
  style?: "default" | "cancel" | "destructive";
  onPress?: () => void;
}

export interface AlertRequest {
  id: number;
  title: string;
  message: string;
  buttons: readonly AlertButton[];
  onDismiss: (() => void) | undefined;
}

let queue: readonly AlertRequest[] = [];
let seq = 0;
const listeners = new Set<() => void>();

function set(next: readonly AlertRequest[]) {
  queue = next;
  for (const l of listeners) l();
}

export const alertStore = {
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
  current: () => queue[0] ?? null,
  /** Closes the dialog, then runs the button (or the dismiss handler). */
  close(id: number, button?: AlertButton) {
    const request = queue.find((r) => r.id === id);
    if (!request) return;
    set(queue.filter((r) => r.id !== id));
    if (button) button.onPress?.();
    else request.onDismiss?.();
  },
  reset() {
    set([]);
  },
};

export const Alert = {
  alert(
    title: string,
    message = "",
    buttons: readonly AlertButton[] = [{ text: "OK" }],
    options?: { cancelable?: boolean; onDismiss?: () => void },
  ) {
    seq += 1;
    set([
      ...queue,
      { id: seq, title, message, buttons, onDismiss: options?.onDismiss },
    ]);
  },
};
