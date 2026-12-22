import {
  type RefObject,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import {
  type HostInstance,
  Keyboard,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  type ScrollViewInstance,
  TextInput,
} from "react-native";

/** Space kept between the focused field and the edge it would hide under. */
const MARGIN = 16;

/**
 * Keeps the focused field on screen while the keyboard is up. Put `frame`,
 * `reveal` as `onLayout` and `onFocus` on a View around the ScrollView, and
 * `onScroll` and `onContentSizeChange` on the ScrollView. A field's focus event
 * bubbles up to the View. `paused` is for a sheet with its own field over the list.
 * `open` says whether the keyboard is up. Call `reset` when the ScrollView
 * mounts again, because it starts at the top.
 */
export function useKeyboardRoom(
  scroll: RefObject<ScrollViewInstance | null>,
  paused = false,
) {
  const frame = useRef<HostInstance>(null);
  const offset = useRef(0);
  const [open, setOpen] = useState(false);

  const onScroll = useCallback((e: NativeSyntheticEvent<NativeScrollEvent>) => {
    offset.current = e.nativeEvent.contentOffset.y;
  }, []);
  const reset = useCallback(() => {
    offset.current = 0;
  }, []);
  // The field `reveal` last saw, and how tall it was.
  const seen = useRef<{ field: HostInstance; height: number } | null>(null);
  const measure = useCallback(
    (onlyIfGrown: boolean) => {
      if (paused) return;
      // React Native Web has no such call. The browser scrolls to the field itself.
      const field = TextInput.State.currentlyFocusedInput?.();
      if (!field || !frame.current) return;
      frame.current.measureInWindow((_x, top, _w, height) => {
        field.measureInWindow((_fx, fieldTop, _fw, fieldHeight) => {
          const before = seen.current;
          seen.current = { field, height: fieldHeight };
          if (
            onlyIfGrown &&
            before?.field === field &&
            fieldHeight <= before.height
          )
            return;
          const under = fieldTop + fieldHeight + MARGIN - (top + height);
          const over = top + MARGIN - fieldTop;
          const by = under > 0 ? under : over > 0 ? -over : 0;
          if (by !== 0)
            scroll.current?.scrollTo({ y: Math.max(0, offset.current + by) });
        });
      });
    },
    [scroll, paused],
  );
  const reveal = useCallback(() => measure(false), [measure]);
  // A note grows as you type. A set added elsewhere also changes the size, and
  // must not pull the list back to a field that still has focus.
  const onContentSizeChange = useCallback(() => measure(true), [measure]);

  useEffect(() => {
    const subs = [
      Keyboard.addListener("keyboardDidShow", () => {
        setOpen(true);
        reveal();
      }),
      Keyboard.addListener("keyboardDidHide", () => setOpen(false)),
    ];
    return () => {
      for (const s of subs) s.remove();
    };
  }, [reveal]);
  return { frame, open, onScroll, onContentSizeChange, reveal, reset };
}
