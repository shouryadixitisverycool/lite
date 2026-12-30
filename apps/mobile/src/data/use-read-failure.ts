import { useCallback, useRef, useState } from "react";
import { COME_BACK, notifyFailure } from "@/settings/failure";

/**
 * What a screen's failed reads show. With `onPage`, a failure that leaves the
 * page with nothing to show sets `failed`, and the screen shows `FailedRead`
 * for it. That is one before anything has loaded, or one passed as `emptied`.
 * Every other failure alerts, once until a read succeeds.
 */
export function useReadFailure(title: string, onPage: boolean) {
  const [failed, setFailed] = useState(false);
  const loaded = useRef(false);
  const reported = useRef<"page" | "alert" | null>(null);

  const onSuccess = useCallback(() => {
    loaded.current = true;
    reported.current = null;
    setFailed(false);
  }, []);
  const onFailure = useCallback(
    (e: unknown, emptied = false) => {
      const empty = onPage && (emptied || !loaded.current);
      if (empty) setFailed(true);
      // One on the page doesn't use up the alert: older data can come back over it.
      if (reported.current === "alert" || (empty && reported.current)) return;
      reported.current = empty ? "page" : "alert";
      if (empty) console.warn(title, e);
      else notifyFailure(title, e, COME_BACK);
    },
    [title, onPage],
  );
  const failureFor = (refresh: () => Promise<void>): ReadFailure | null =>
    failed
      ? {
          title,
          retry: () => {
            // The page goes until the answer, so the tap shows, and a second failure is announced again.
            reported.current = null;
            setFailed(false);
            void refresh();
          },
        }
      : null;
  return { failureFor, onSuccess, onFailure };
}

/** Goes to `FailedRead`. Null unless a failed read left the page empty and the screen asked for it. */
export interface ReadFailure {
  title: string;
  retry: () => void;
}
