import { type Href, useRouter } from "expo-router";
import {
  type ComponentRef,
  type ReactNode,
  useEffect,
  useRef,
  useState,
} from "react";
import {
  AccessibilityInfo,
  ActivityIndicator,
  Animated,
  type LayoutChangeEvent,
  Pressable,
  ScrollView,
  type ScrollViewProps,
  type StyleProp,
  View,
  type ViewStyle,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useReduceMotion } from "@/friends/components";
import { Haptic } from "@/ui/haptic";
import { Text, TextInput, themedStyles, useColors } from "@/ui/theme";
import { Glyph, type GlyphName } from "./glyph";
import { usePan } from "./use-pan";

/** The page frame: clear of the status bar, a back arrow, a title set large, and room for one or two actions. */
export function Screen({
  title,
  onBack,
  right,
  children,
  scroll,
  center = false,
}: {
  title?: string | undefined;
  /** Undefined hides the arrow. "auto" goes back, or home from a cold deep link. */
  onBack?: "auto" | (() => void) | undefined;
  right?: ReactNode;
  children?: ReactNode;
  /** Scrolls the body with these props. */
  scroll?: ScrollViewProps | true;
  center?: boolean;
}) {
  const styles = useStyles();
  const { top, bottom } = useSafeAreaInsets();
  const router = useRouter();
  const back =
    onBack === "auto"
      ? () => (router.canGoBack() ? router.back() : router.replace("/" as Href))
      : onBack;
  const head = (title !== undefined || back || right) && (
    <View style={styles.top}>
      {back && <IconButton glyph="back" label="Back" onPress={back} />}
      <Text
        style={[styles.title, !back && styles.titleAlone]}
        numberOfLines={1}
        adjustsFontSizeToFit
        accessibilityRole="header"
      >
        {title ?? ""}
      </Text>
      {right}
    </View>
  );
  return (
    <View style={[styles.flex, { paddingTop: top }]}>
      {head}
      {scroll ? (
        <ScrollView
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
          {...(scroll === true ? {} : scroll)}
          contentContainerStyle={[
            styles.body,
            { paddingBottom: 32 + bottom },
            scroll === true ? undefined : scroll.contentContainerStyle,
          ]}
        >
          {children}
        </ScrollView>
      ) : (
        <View style={[styles.flex, center && styles.center]}>{children}</View>
      )}
    </View>
  );
}

export function IconButton({
  glyph,
  label,
  hint,
  onPress,
  size = 26,
  tone = "text",
  filled = false,
  disabled = false,
  selected,
}: {
  glyph: GlyphName;
  label: string;
  hint?: string;
  onPress: () => void;
  size?: number;
  tone?: "text" | "muted" | "error" | "brass";
  filled?: boolean;
  disabled?: boolean;
  selected?: boolean;
}) {
  const styles = useStyles();
  const c = useColors();
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={hint}
      accessibilityState={
        selected === undefined ? { disabled } : { disabled, selected }
      }
      style={({ pressed }) => [
        styles.icon,
        filled && styles.iconFilled,
        disabled && styles.off,
        pressed && styles.sunk,
      ]}
    >
      <Glyph name={glyph} size={size} color={filled ? c.onPrimary : c[tone]} />
    </Pressable>
  );
}

type PadKind = "iron" | "steel" | "bare" | "danger" | "brass";

/**
 * The thing you press. It's a rubber pad: it sinks under the thumb. With
 * `hold`, it only fires once the fill reaches the end, which replaces a
 * second "are you sure" for things you can't take back. A screen reader's
 * double tap fires it at once.
 */
export function Pad({
  label,
  glyph,
  onPress,
  kind = "steel",
  hold = false,
  busy = false,
  disabled = false,
  accessibilityLabel,
  tall = false,
  children,
  style,
}: {
  label?: string | undefined;
  glyph?: GlyphName;
  onPress: () => void;
  kind?: PadKind;
  hold?: boolean;
  busy?: boolean;
  disabled?: boolean;
  accessibilityLabel?: string;
  tall?: boolean;
  children?: ReactNode;
  style?: StyleProp<ViewStyle>;
}) {
  const styles = useStyles();
  const c = useColors();
  const off = disabled || busy;
  const fill = useRef(new Animated.Value(0)).current;
  const [nudge, setNudge] = useState(false);
  const reader = useScreenReader();
  const ink =
    kind === "iron"
      ? c.onPrimary
      : kind === "danger"
        ? c.error
        : kind === "brass"
          ? c.onBrass
          : c.text;
  useEffect(() => {
    if (!nudge) return;
    const t = setTimeout(() => setNudge(false), 1200);
    return () => clearTimeout(t);
  }, [nudge]);
  const run = (to: number, duration: number) =>
    Animated.timing(fill, { toValue: to, duration, useNativeDriver: true });
  return (
    <Pressable
      disabled={off}
      delayLongPress={hold ? HOLD_MS : undefined}
      onPressIn={() => {
        if (!hold) return;
        Haptic.click();
        run(1, HOLD_MS).start();
      }}
      onPressOut={() => {
        if (hold) run(0, 160).start();
      }}
      onLongPress={
        hold
          ? () => {
              fill.setValue(0);
              onPress();
            }
          : undefined
      }
      onPress={() => {
        if (hold && !reader) {
          // Let go too early. Say what it wants.
          Haptic.stop();
          setNudge(true);
          return;
        }
        onPress();
      }}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityHint={hold && !reader ? "Hold to confirm" : undefined}
      accessibilityState={{ disabled: off, busy }}
      style={({ pressed }) => [
        styles.pad,
        styles[kind],
        tall && styles.tall,
        off && styles.off,
        pressed && styles.sunk,
        style,
      ]}
    >
      {hold && (
        <Animated.View
          style={[styles.fill, { transform: [{ scaleX: fill }] }]}
          pointerEvents="none"
        />
      )}
      {busy ? (
        <ActivityIndicator color={ink} />
      ) : (
        (children ?? (
          <>
            {glyph && <Glyph name={glyph} size={24} color={ink} />}
            {label !== undefined && (
              <Text style={[styles.padText, { color: ink }]} numberOfLines={1}>
                {nudge ? "Hold" : label}
              </Text>
            )}
          </>
        ))
      )}
    </Pressable>
  );
}

const HOLD_MS = 650;

let readerOn = false;
function useScreenReader(): boolean {
  const [on, setOn] = useState(readerOn);
  useEffect(() => {
    const set = (v: boolean) => {
      readerOn = v;
      setOn(v);
    };
    AccessibilityInfo.isScreenReaderEnabled().then(set, () => {});
    const sub = AccessibilityInfo.addEventListener("screenReaderChanged", set);
    return () => sub.remove();
  }, []);
  return on;
}

/**
 * One choice out of a few: a collar on a steel rail. Slide it and it clicks
 * into each stop, or tap a stop.
 */
export function Detents<T extends string>({
  options,
  value,
  onChange,
  label,
}: {
  options: readonly {
    value: T;
    label: string;
    glyph?: GlyphName;
    /** Shown in place of the label, which screen readers still get. */
    text?: string;
  }[];
  value: T;
  onChange: (value: T) => void;
  /** What the choice is, for screen readers. */
  label: string;
}) {
  const styles = useStyles();
  const c = useColors();
  const reduce = useReduceMotion() !== false;
  const [width, setWidth] = useState(0);
  const at = Math.max(
    0,
    options.findIndex((o) => o.value === value),
  );
  const step = width / Math.max(1, options.length);
  const x = useRef(new Animated.Value(0)).current;
  const over = useRef(at);
  const from = useRef(0);
  const settle = (i: number) => {
    if (reduce) return x.setValue(i * step);
    Animated.spring(x, {
      toValue: i * step,
      stiffness: 420,
      damping: 30,
      mass: 1,
      useNativeDriver: true,
    }).start();
  };
  const settleRef = useRef(settle);
  settleRef.current = settle;
  // biome-ignore lint/correctness/useExhaustiveDependencies: moves when the stop or the width changes
  useEffect(() => {
    over.current = at;
    settleRef.current(at);
  }, [at, width]);
  const stopAt = (px: number) =>
    Math.min(options.length - 1, Math.max(0, Math.round(px / step)));
  const pan = usePan({
    axis: "x",
    onStart: () => {
      from.current = at * step;
      x.stopAnimation();
    },
    onMove: ({ dx }) => {
      const px = Math.min(
        (options.length - 1) * step,
        Math.max(0, from.current + dx),
      );
      x.setValue(px);
      const i = stopAt(px);
      if (i !== over.current) {
        over.current = i;
        Haptic.click();
      }
    },
    onEnd: ({ dx }, cancelled) => {
      const i = cancelled ? at : stopAt(from.current + dx);
      settle(i);
      const next = options[i];
      if (next && next.value !== value) onChange(next.value);
    },
  });
  return (
    <View
      style={styles.rail}
      onLayout={(e) => setWidth(e.nativeEvent.layout.width)}
      accessibilityRole="radiogroup"
      accessibilityLabel={label}
      {...pan}
    >
      <View style={styles.railLine} pointerEvents="none" />
      {width > 0 && (
        <Animated.View
          pointerEvents="none"
          style={[
            styles.collar,
            { width: step - 4, transform: [{ translateX: x }] },
          ]}
        >
          <View style={styles.bolt} />
        </Animated.View>
      )}
      {options.map((o) => {
        const on = o.value === value;
        const ink = on ? c.onPrimary : c.text;
        return (
          <Pressable
            key={o.value}
            onPress={() => {
              if (on) return;
              Haptic.click();
              onChange(o.value);
            }}
            accessibilityRole="radio"
            accessibilityLabel={o.label}
            accessibilityState={{ checked: on }}
            style={styles.stop}
          >
            {o.glyph ? (
              <Glyph name={o.glyph} size={24} color={ink} />
            ) : (
              <Text
                style={[styles.stopText, { color: ink }]}
                numberOfLines={1}
                adjustsFontSizeToFit
              >
                {o.text ?? o.label}
              </Text>
            )}
          </Pressable>
        );
      })}
    </View>
  );
}

/** A stamped-in text field. The label sits inside until there's text, then only screen readers get it. */
export function Field({
  label,
  invalid = false,
  onClear,
  large = false,
  style,
  ...input
}: {
  label: string;
  invalid?: boolean;
  onClear?: () => void;
  large?: boolean;
} & React.ComponentProps<typeof TextInput>) {
  const styles = useStyles();
  return (
    <View style={[styles.field, invalid && styles.fieldBad]}>
      <TextInput
        accessibilityLabel={label}
        placeholder={label}
        {...input}
        style={[styles.input, large && styles.inputLarge, style]}
      />
      {onClear && (input.value ?? "") !== "" && (
        <IconButton glyph="close" label="Clear" size={18} onPress={onClear} />
      )}
    </View>
  );
}

/** Keeps the chosen item of a sideways strip in view, however long the strip gets. */
export function useInView(id: string | undefined) {
  const reduce = useReduceMotion() !== false;
  const strip = useRef<ComponentRef<typeof ScrollView>>(null);
  const places = useRef(new Map<string, number>()).current;
  const show = () => {
    const x = id === undefined ? undefined : places.get(id);
    if (x !== undefined)
      strip.current?.scrollTo({ x: Math.max(0, x - 100), animated: !reduce });
  };
  const latest = useRef(show);
  latest.current = show;
  // biome-ignore lint/correctness/useExhaustiveDependencies: moves when another item is chosen
  useEffect(() => latest.current(), [id]);
  /** Goes on each item's `onLayout`. */
  const place = (key: string) => (e: LayoutChangeEvent) => {
    places.set(key, e.nativeEvent.layout.x);
    if (key === id) latest.current();
  };
  return { strip, place };
}

/** What went wrong, next to where it went wrong. */
export function Fault({ children }: { children: string }) {
  const styles = useStyles();
  const c = useColors();
  return (
    <View style={styles.fault} accessible accessibilityRole="alert">
      <Glyph name="alert" size={20} color={c.error} />
      <Text style={styles.faultText}>{children}</Text>
    </View>
  );
}

/**
 * A row you can throw. Right does the good thing, left takes it away. The
 * shape under each edge shows through as it moves, and a small lip shows
 * there's something there to pull. A screen reader can't throw it, so the row
 * needs a button or an action that does the same.
 */
export function Slide({
  children,
  right,
  left,
}: {
  children: ReactNode;
  /** Pulled to the right. */
  right?: { glyph: GlyphName; onGo: () => void } | undefined;
  /** Pulled to the left. */
  left?: { glyph: GlyphName; onGo: () => void } | undefined;
}) {
  const styles = useStyles();
  const c = useColors();
  const reduce = useReduceMotion() !== false;
  const x = useRef(new Animated.Value(0)).current;
  const armed = useRef(0);
  const back = () => {
    if (reduce) return x.setValue(0);
    Animated.spring(x, {
      toValue: 0,
      stiffness: 260,
      damping: 22,
      mass: 1,
      useNativeDriver: true,
    }).start();
  };
  const pan = usePan({
    axis: "x",
    onMove: ({ dx }) => {
      const side = dx > 0 ? right : left;
      // Nothing that way: it gives a little and stops.
      const to = side ? dx : dx * 0.12;
      x.setValue(
        Math.abs(to) > 96
          ? Math.sign(to) * (96 + (Math.abs(to) - 96) * 0.35)
          : to,
      );
      const now = side && Math.abs(dx) > 84 ? Math.sign(dx) : 0;
      if (now !== armed.current) {
        armed.current = now;
        if (now !== 0) Haptic.click();
      }
    },
    onEnd: (_m, cancelled) => {
      const go = armed.current;
      armed.current = 0;
      back();
      if (cancelled) return;
      if (go > 0) right?.onGo();
      if (go < 0) left?.onGo();
    },
  });
  return (
    <View {...pan}>
      <View style={styles.under} pointerEvents="none">
        {right && <Glyph name={right.glyph} size={26} color={c.text} />}
        <View style={styles.flex} />
        {left && <Glyph name={left.glyph} size={26} color={c.error} />}
      </View>
      <Animated.View style={{ transform: [{ translateX: x }] }}>
        {children}
      </Animated.View>
    </View>
  );
}

/** Something isn't there, or couldn't be read. One line and one way out. */
export function Dead({
  glyph,
  title,
  detail,
  action,
  onAction,
}: {
  glyph: GlyphName;
  title: string;
  detail?: string | undefined;
  action?: string;
  onAction?: () => void;
}) {
  const c = useColors();
  const styles = useStyles();
  return (
    <View style={styles.dead}>
      <Glyph name={glyph} size={64} color={c.muted} weight={1.8} />
      <Text style={styles.deadTitle} accessibilityRole="alert">
        {title}
      </Text>
      {detail ? <Text style={styles.deadDetail}>{detail}</Text> : null}
      {action && onAction && (
        <Pad kind="iron" label={action} onPress={onAction} />
      )}
    </View>
  );
}

const useStyles = themedStyles((c) => ({
  flex: { flex: 1 },
  center: { flex: 1, alignItems: "center", justifyContent: "center" },
  top: {
    minHeight: 52,
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 8,
    gap: 2,
  },
  title: { flex: 1, fontSize: 34, lineHeight: 40, fontWeight: "800" },
  titleAlone: { paddingLeft: 12 },
  body: { paddingHorizontal: 20, paddingTop: 8, gap: 16 },
  icon: {
    width: 48,
    height: 48,
    borderRadius: 10,
    alignItems: "center",
    justifyContent: "center",
  },
  iconFilled: { backgroundColor: c.primary },
  off: { opacity: 0.38 },
  sunk: { transform: [{ translateY: 3 }, { scale: 0.985 }] },
  pad: {
    minHeight: 56,
    borderRadius: 10,
    paddingHorizontal: 20,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 10,
    overflow: "hidden",
  },
  tall: { minHeight: 76 },
  iron: { backgroundColor: c.primary },
  steel: { backgroundColor: c.well },
  bare: { backgroundColor: "transparent" },
  danger: { backgroundColor: c.well },
  brass: { backgroundColor: c.pr },
  padText: { fontSize: 22, fontWeight: "800" },
  fill: {
    position: "absolute",
    left: 0,
    top: 0,
    bottom: 0,
    width: "120%",
    transformOrigin: "left",
    backgroundColor: c.muted,
    opacity: 0.4,
  },
  rail: { height: 48, flexDirection: "row", alignItems: "center" },
  railLine: {
    position: "absolute",
    left: 0,
    right: 0,
    height: 14,
    borderRadius: 3,
    backgroundColor: c.well,
  },
  collar: {
    position: "absolute",
    left: 2,
    height: 40,
    borderRadius: 7,
    backgroundColor: c.primary,
    alignItems: "center",
  },
  bolt: {
    position: "absolute",
    top: -5,
    width: 14,
    height: 7,
    borderRadius: 2,
    backgroundColor: c.primary,
  },
  stop: {
    flex: 1,
    height: 48,
    alignItems: "center",
    justifyContent: "center",
  },
  stopText: { fontSize: 19, fontWeight: "800" },
  field: {
    minHeight: 56,
    borderRadius: 10,
    paddingLeft: 16,
    paddingRight: 4,
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: c.well,
  },
  fieldBad: { borderWidth: 2, borderColor: c.error },
  input: { flex: 1, minWidth: 0, minHeight: 56, fontSize: 21 },
  inputLarge: { fontSize: 32, fontWeight: "800" },
  fault: { flexDirection: "row", gap: 8, alignItems: "center" },
  faultText: { flex: 1, color: c.error, fontSize: 18 },
  under: {
    position: "absolute",
    left: 14,
    right: 14,
    top: 0,
    bottom: 0,
    flexDirection: "row",
    alignItems: "center",
  },
  dead: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    gap: 14,
    padding: 32,
  },
  deadTitle: { fontSize: 28, fontWeight: "800", textAlign: "center" },
  deadDetail: { fontSize: 18, color: c.muted, textAlign: "center" },
}));
