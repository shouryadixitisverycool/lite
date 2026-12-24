/** Browsers copy rather than share: desktop ones mostly have no share sheet. */
export const shareLabel = "Copy invite";

/** Copies `message` to the clipboard. */
export async function shareText(
  message: string,
): Promise<"shared" | "copied" | "failed"> {
  try {
    await navigator.clipboard.writeText(message);
    return "copied";
  } catch {
    return "failed";
  }
}
