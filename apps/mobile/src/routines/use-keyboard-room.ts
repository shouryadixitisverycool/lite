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
 * `onScroll` on the ScrollView. A field's focus event bubbles up to the View.
 * `open` says whether the keyboard is up. Call `reset` when the ScrollView
 * mounts again, because it starts at the top.
 */
export function useKeyboardRoom(scroll: RefObject<ScrollViewInstance | null>) {
  const frame = useRef<HostInstance>(null);
  const offset = useRef(0);
  const [open, setOpen] = useState(false);

  const onScroll = useCallback((e: NativeSyntheticEvent<NativeScrollEvent>) => {
    offset.current = e.nativeEvent.contentOffset.y;
  }, []);
  const reset = useCallback(() => {
    offset.current = 0;
  }, []);
  const reveal = useCallback(() => {
    // React Native Web has no such call. The browser scrolls to the field itself.
    const field = TextInput.State.currentlyFocusedInput?.();
    if (!field || !frame.current) return;
    frame.current.measureInWindow((_x, top, _w, height) => {
      field.measureInWindow((_fx, fieldTop, _fw, fieldHeight) => {
        const under = fieldTop + fieldHeight + MARGIN - (top + height);
        const over = top + MARGIN - fieldTop;
        const by = under > 0 ? under : over > 0 ? -over : 0;
        if (by !== 0)
          scroll.current?.scrollTo({ y: Math.max(0, offset.current + by) });
      });
    });
  }, [scroll]);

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
  return { frame, open, onScroll, reveal, reset };
}
