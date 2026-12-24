import { Share } from "react-native";

/** The button label for handing text to another app. */
export const shareLabel = "Share invite";

/**
 * Opens the system share sheet with `message`. Resolves to what happened, so
 * the screen can confirm a copy (web) or stay quiet (the sheet speaks for itself).
 */
export async function shareText(
  message: string,
): Promise<"shared" | "copied" | "failed"> {
  try {
    await Share.share({ message });
    return "shared";
  } catch {
    return "failed";
  }
}
