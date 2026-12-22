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
 * Keeps the focused field on screen when the keyboard shrinks the list. Put
 * `frame` and `onLayout` on a View around the ScrollView, and `onScroll` on
 * the ScrollView. `open` says whether the keyboard is up.
 */
export function useKeyboardRoom(scroll: RefObject<ScrollViewInstance | null>) {
  const frame = useRef<HostInstance>(null);
  const offset = useRef(0);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const subs = [
      Keyboard.addListener("keyboardDidShow", () => setOpen(true)),
      Keyboard.addListener("keyboardDidHide", () => setOpen(false)),
    ];
    return () => {
      for (const s of subs) s.remove();
    };
  }, []);

  const onScroll = useCallback((e: NativeSyntheticEvent<NativeScrollEvent>) => {
    offset.current = e.nativeEvent.contentOffset.y;
  }, []);
  const onLayout = useCallback(() => {
    // React Native Web has no such call. The browser scrolls to the field itself.
    const field = TextInput.State.currentlyFocusedInput?.();
    if (!field || !frame.current) return;
    frame.current.measureInWindow((_x, top, _w, height) => {
      field.measureInWindow((_fx, fieldTop, _fw, fieldHeight) => {
        const under = fieldTop + fieldHeight + MARGIN - (top + height);
        if (under > 0) scroll.current?.scrollTo({ y: offset.current + under });
      });
    });
  }, [scroll]);
  return { frame, open, onScroll, onLayout };
}
