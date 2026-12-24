import { getDocumentAsync } from "expo-document-picker";
import type { PickedCsv } from "./picked-csv";

export type { PickedCsv } from "./picked-csv";

/**
 * Pasting a whole export into a text box is only for testing on a phone, so
 * the paste option shows in development builds only.
 */
export const canPasteCsv = __DEV__;

// Android file managers label CSVs inconsistently, so text/* stays in.
const CSV_TYPES = [
  "text/csv",
  "text/comma-separated-values",
  "application/csv",
  "application/vnd.ms-excel",
  "text/*",
];

/** Opens the system file picker for one CSV and reads it as UTF-8 text. */
export async function pickCsv(): Promise<PickedCsv> {
  let result: Awaited<ReturnType<typeof getDocumentAsync>>;
  try {
    // Copied to the cache so a content:// URI from another app stays readable.
    result = await getDocumentAsync({
      type: CSV_TYPES,
      copyToCacheDirectory: true,
      multiple: false,
    });
  } catch {
    return { kind: "error", message: "Couldn't open the file picker." };
  }
  const asset = result.canceled ? undefined : result.assets[0];
  if (!asset) return { kind: "canceled" };
  try {
    const response = await fetch(asset.uri);
    if (!response.ok) {
      return { kind: "error", message: `Couldn't read ${asset.name}.` };
    }
    const text = await response.text();
    return { kind: "picked", name: asset.name, text };
  } catch {
    return { kind: "error", message: `Couldn't read ${asset.name}.` };
  }
}
