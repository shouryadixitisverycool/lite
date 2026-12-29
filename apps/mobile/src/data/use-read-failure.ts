import { useCallback, useRef, useState } from "react";
import { COME_BACK, notifyFailure } from "@/settings/failure";

/**
 * What a screen's failed reads show. With `onPage`, a failure before anything
 * has loaded sets `failed`, and the screen shows `FailedRead` for it. Every
 * other failure alerts, once until a read succeeds.
 */
export function useReadFailure(title: string, onPage: boolean) {
  const [failed, setFailed] = useState(false);
  const loaded = useRef(false);
  const reported = useRef(false);

  const onSuccess = useCallback(() => {
    loaded.current = true;
    reported.current = false;
    setFailed(false);
  }, []);
  const onFailure = useCallback(
    (e: unknown) => {
      const first = onPage && !loaded.current;
      if (first) setFailed(true);
      if (reported.current) return;
      reported.current = true;
      if (first) console.warn(title, e);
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
            reported.current = false;
            setFailed(false);
            void refresh();
          },
        }
      : null;
  return { failureFor, onSuccess, onFailure };
}

/** Goes to `FailedRead`. Null unless the first read failed and the screen asked for it. */
export interface ReadFailure {
  title: string;
  retry: () => void;
}
