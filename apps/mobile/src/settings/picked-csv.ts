/** What the CSV picker returns. The text is the whole file, decoded as UTF-8. */
export type PickedCsv =
  | { kind: "picked"; name: string; text: string }
  | { kind: "canceled" }
  | { kind: "error"; message: string };
