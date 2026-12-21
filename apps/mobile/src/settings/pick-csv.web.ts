import type { PickedCsv } from "./picked-csv";

export type { PickedCsv } from "./picked-csv";

/** A browser can always paste, and it's the quickest way to try a file on web. */
export const canPasteCsv = true;

/** Opens the browser's file chooser for one CSV and reads it as UTF-8 text. */
export function pickCsv(): Promise<PickedCsv> {
  if (typeof document === "undefined")
    return Promise.resolve({
      kind: "error",
      message: "Picking a file isn't available here.",
    });
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = ".csv,text/csv";
    input.style.display = "none";
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const finish = (result: PickedCsv) => {
      if (settled) return;
      settled = true;
      window.removeEventListener("focus", onFocus);
      if (timer !== null) clearTimeout(timer);
      input.remove();
      resolve(result);
    };
    input.addEventListener("change", () => {
      const file = input.files?.[0];
      if (!file) return finish({ kind: "canceled" });
      file.text().then(
        (text) => finish({ kind: "picked", name: file.name, text }),
        () => finish({ kind: "error", message: `Couldn't read ${file.name}.` }),
      );
    });
    // Fired when the chooser closes without a file, in browsers that support it.
    input.addEventListener("cancel", () => finish({ kind: "canceled" }));
    // Elsewhere the page gets focus back when the chooser closes. `change`
    // can land a moment after that, so wait before calling it a cancel.
    function onFocus() {
      window.removeEventListener("focus", onFocus);
      timer = setTimeout(() => {
        if (!input.files?.length) finish({ kind: "canceled" });
      }, 1000);
    }
    window.addEventListener("focus", onFocus);
    document.body.appendChild(input);
    input.click();
  });
}
