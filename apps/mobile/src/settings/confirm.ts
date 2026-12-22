import { ask } from "@/ui/ask";

export interface ConfirmOptions {
  title: string;
  message: string;
  confirm: string;
  destructive?: boolean;
  /** The way out, when "Cancel" isn't clear enough. */
  cancel?: string;
}

/** Asks before something that's hard to take back. Resolves false on Cancel or dismiss. */
export const confirmAction = (options: ConfirmOptions): Promise<boolean> =>
  ask(options);

export function notify(title: string, message: string): void {
  void ask({ title, message });
}
