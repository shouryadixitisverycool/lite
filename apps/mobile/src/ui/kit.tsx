// The controls every screen uses. They take their colours from the room they
// stand in, so a friend's page is that friend's colour without a screen asking.
import {
  createContext,
  type ReactNode,
  use,
  useEffect,
  useRef,
  useState,
} from "react";
import {
  ActivityIndicator,
  Animated,
  Modal,
  PanResponder,
  Pressable,
  Text as RNText,
  ScrollView,
  type StyleProp,
  StyleSheet,
  TextInput,
  type TextInputProps,
  type TextProps,
  type TextStyle,
  useWindowDimensions,
  View,
  type ViewStyle,
} from "react-native";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { stage } from "@/stage/engine";
import {
  HEAT,
  ON_HEAT,
  type Person,
  type Room,
  useRoomColors,
} from "@/stage/people";
import { Haptic } from "./haptic";
import { Icon, type IconName } from "./icon";

export const RoomContext = createContext<Room | null>(null);

/** The colours of the space this is in. Outside any person's room, the shared one. */
export function useRoom(): Room {
  const shared = useRoomColors(null);
  return use(RoomContext) ?? shared;
}
export function InRoom({
  person,
  children,
}: {
  person: Person | null;
  children: ReactNode;
}) {
  return <RoomContext value={useRoomColors(person)}>{children}</RoomContext>;
}

// --- words -------------------------------------------------------------------

const TYPE = {
  /** The one number a screen is about. */
  huge: {
    fontFamily: "AnybodyWide",
    fontSize: 60,
    lineHeight: 62,
    letterSpacing: -2,
  },
  /** A name, or a set. */
  big: {
    fontFamily: "AnybodyWide",
    fontSize: 30,
    lineHeight: 34,
    letterSpacing: -0.8,
  },
  title: {
    fontFamily: "AnybodyWide",
    fontSize: 19,
    lineHeight: 24,
    letterSpacing: -0.3,
  },
  num: { fontFamily: "AnybodyBold", fontSize: 19, lineHeight: 24 },
  text: { fontFamily: "AnybodyText", fontSize: 16, lineHeight: 22 },
  small: {
    fontFamily: "AnybodyNarrow",
    fontSize: 16.5,
    lineHeight: 20,
    letterSpacing: 0.2,
  },
} as const satisfies Record<string, TextStyle>;
export type TypeName = keyof typeof TYPE;
export type Tone = "ink" | "soft" | "heat" | "onHeat" | "onSolid";

export function T({
  as = "text",
  tone = "ink",
  style,
  ...rest
}: TextProps & { as?: TypeName | undefined; tone?: Tone }) {
  const room = useRoom();
  const color = {
    ink: room.ink,
    soft: room.soft,
    heat: room.heatInk,
    onHeat: ON_HEAT,
    onSolid: room.onSolid,
  }[tone];
  return (
    <RNText
      maxFontSizeMultiplier={as === "huge" || as === "big" ? 1.15 : 1.5}
      {...rest}
      style={[
        TYPE[as],
        { color, fontVariant: ["tabular-nums"] },
        // Dragging over a page in a browser turns bodies; it must not paint text.
        !rest.selectable && { userSelect: "none" },
        style,
      ]}
    />
  );
}

// --- touch -------------------------------------------------------------------

/** Anything you can press. It gives under the finger and springs back. */
export function Press({
  onPress,
  onLongPress,
  haptic = "tick",
  label,
  hint,
  role = "button",
  selected,
  disabled = false,
  busy,
  style,
  hitSlop,
  give = 0.94,
  children,
}: {
  onPress: () => void;
  onLongPress?: (() => void) | undefined;
  haptic?: keyof typeof Haptic | null | undefined;
  label: string;
  hint?: string | undefined;
  role?: "button" | "tab" | "radio" | "checkbox" | "link" | undefined;
  selected?: boolean | undefined;
  disabled?: boolean | undefined;
  busy?: boolean | undefined;
  style?: StyleProp<ViewStyle> | undefined;
  hitSlop?: number | undefined;
  give?: number | undefined;
  children?: ReactNode | undefined;
}) {
  const scale = useRef(new Animated.Value(1)).current;
  const to = (v: number) => {
    if (stage.calm) return scale.setValue(1);
    Animated.spring(scale, {
      toValue: v,
      speed: 40,
      bounciness: v === 1 ? 12 : 0,
      useNativeDriver: true,
    }).start();
  };
  return (
    <Pressable
      onPressIn={() => to(give)}
      onPressOut={() => to(1)}
      onPress={() => {
        if (haptic) Haptic[haptic]();
        onPress();
      }}
      onLongPress={onLongPress}
      disabled={disabled || busy === true}
      hitSlop={hitSlop}
      accessibilityRole={role}
      accessibilityLabel={label}
      accessibilityHint={hint}
      accessibilityState={{
        disabled,
        ...(busy !== undefined && { busy }),
        ...(selected !== undefined &&
          (role === "checkbox" ? { checked: selected } : { selected })),
      }}
      style={[StyleSheet.flatten(style)?.flex !== undefined && { flex: 1 }]}
    >
      <Animated.View
        style={[style, disabled && styles.off, { transform: [{ scale }] }]}
      >
        {children}
      </Animated.View>
    </Pressable>
  );
}

/** A round key with one picture on it. */
export function Key({
  icon,
  label,
  onPress,
  size = 52,
  tone = "pad",
  ...rest
}: {
  icon: IconName;
  label: string;
  onPress: () => void;
  size?: number | undefined;
  tone?: "pad" | "solid" | "bare" | "heat" | undefined;
} & Pick<
  React.ComponentProps<typeof Press>,
  "disabled" | "busy" | "haptic" | "hint" | "selected"
>) {
  const room = useRoom();
  const on = tone === "solid" || rest.selected === true;
  const bg =
    tone === "heat"
      ? HEAT
      : on
        ? room.solid
        : tone === "bare"
          ? "transparent"
          : room.pad;
  const ink = tone === "heat" ? ON_HEAT : on ? room.onSolid : room.ink;
  return (
    <Press
      label={label}
      onPress={onPress}
      hitSlop={size < 48 ? (48 - size) / 2 : 0}
      give={0.88}
      {...rest}
      style={{
        width: size,
        height: size,
        borderRadius: size / 2,
        backgroundColor: bg,
        alignItems: "center",
        justifyContent: "center",
      }}
    >
      {rest.busy ? (
        <ActivityIndicator color={ink} />
      ) : (
        <Icon name={icon} color={ink} size={Math.round(size * 0.46)} />
      )}
    </Press>
  );
}

/** The wide control at your thumb. Heat only when pressing it logs work. */
export function Bar({
  label,
  icon,
  onPress,
  tone = "solid",
  tall = false,
  children,
  ...rest
}: {
  label: string;
  icon?: IconName | undefined;
  onPress: () => void;
  tone?: "solid" | "pad" | "heat" | "danger" | undefined;
  tall?: boolean | undefined;
  children?: ReactNode | undefined;
} & Pick<
  React.ComponentProps<typeof Press>,
  "disabled" | "busy" | "haptic" | "hint" | "style"
> & { spoken?: string }) {
  const room = useRoom();
  const { spoken, style, ...press } = rest;
  const bg = { solid: room.solid, pad: room.pad, heat: HEAT, danger: room.pad }[
    tone
  ];
  const ink = {
    solid: room.onSolid,
    pad: room.ink,
    heat: ON_HEAT,
    danger: room.heatInk,
  }[tone];
  return (
    <Press
      label={spoken ?? label}
      onPress={onPress}
      give={0.97}
      {...press}
      style={[
        styles.bar,
        {
          backgroundColor: bg,
          minHeight: tall ? 84 : 60,
          borderRadius: tall ? 30 : 24,
        },
        style,
      ]}
    >
      {children ??
        (rest.busy ? (
          <ActivityIndicator color={ink} />
        ) : (
          <>
            {icon && <Icon name={icon} color={ink} size={tall ? 30 : 24} />}
            {label !== "" && (
              <RNText
                numberOfLines={1}
                maxFontSizeMultiplier={1.3}
                style={[
                  label.length > 15 ? TYPE.num : TYPE.title,
                  { color: ink, flexShrink: 1 },
                ]}
              >
                {label}
              </RNText>
            )}
          </>
        ))}
    </Press>
  );
}

/** A small choice: a filter, a kind, a unit. */
export function Token({
  label,
  selected = false,
  onPress,
  icon,
  spoken,
  role = "button",
  disabled,
  hint,
}: {
  label: string;
  selected?: boolean | undefined;
  onPress: () => void;
  icon?: IconName | undefined;
  spoken?: string | undefined;
  role?: "button" | "radio" | "checkbox" | undefined;
  disabled?: boolean | undefined;
  hint?: string | undefined;
}) {
  const room = useRoom();
  const ink = selected ? room.onSolid : room.ink;
  return (
    <Press
      label={spoken ?? label}
      onPress={onPress}
      selected={selected}
      role={role}
      disabled={disabled}
      hint={hint}
      style={[
        styles.token,
        { backgroundColor: selected ? room.solid : room.pad },
      ]}
    >
      {icon && <Icon name={icon} size={17} color={ink} />}
      {label !== "" && (
        <RNText
          style={[TYPE.small, { color: ink }]}
          numberOfLines={1}
          maxFontSizeMultiplier={1.4}
        >
          {label}
        </RNText>
      )}
    </Press>
  );
}

/** One of a few, on one track. Slide along it or tap. */
export function Pick<V extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: V;
  options: readonly {
    value: V;
    label: string;
    spoken?: string | undefined;
    icon?: IconName;
  }[];
  onChange: (v: V) => void;
}) {
  const room = useRoom();
  const [width, setWidth] = useState(0);
  const at = Math.max(
    0,
    options.findIndex((o) => o.value === value),
  );
  const cell = width / options.length;
  const x = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    if (stage.calm || width === 0) return x.setValue(at * cell);
    Animated.spring(x, {
      toValue: at * cell,
      speed: 24,
      bounciness: 8,
      useNativeDriver: true,
    }).start();
  }, [at, cell, width, x]);
  const live = useRef({ cell, options, value, onChange });
  live.current = { cell, options, value, onChange };
  const dragFrom = useRef<number | null>(null);
  const pan = useRef(
    PanResponder.create({
      onMoveShouldSetPanResponder: (_, g) =>
        Math.abs(g.dx) > 8 && Math.abs(g.dx) > Math.abs(g.dy),
      onPanResponderMove: (_, g) => {
        const l = live.current;
        const from = Math.max(
          0,
          l.options.findIndex((o) => o.value === l.value),
        );
        dragFrom.current ??= from;
        const base = dragFrom.current;
        const i = Math.max(
          0,
          Math.min(
            l.options.length - 1,
            base + Math.round(g.dx / (l.cell || 1)),
          ),
        );
        const next = l.options[i];
        if (next && next.value !== l.value) {
          Haptic.tick();
          l.onChange(next.value);
        }
      },
      onPanResponderRelease: () => {
        dragFrom.current = null;
      },
      onPanResponderTerminate: () => {
        dragFrom.current = null;
      },
    }),
  ).current;
  return (
    <View
      {...pan.panHandlers}
      onLayout={(e) => setWidth(e.nativeEvent.layout.width)}
      style={[styles.pick, { backgroundColor: room.pad }]}
      accessibilityRole="radiogroup"
      accessibilityLabel={label}
    >
      <Animated.View
        style={[
          styles.pickAt,
          {
            width: cell,
            backgroundColor: room.solid,
            transform: [{ translateX: x }],
          },
        ]}
      />
      {options.map((o) => {
        const on = o.value === value;
        const ink = on ? room.onSolid : room.ink;
        return (
          <Pressable
            key={o.value}
            onPress={() => {
              if (on) return;
              Haptic.tick();
              onChange(o.value);
            }}
            style={styles.pickCell}
            accessibilityRole="radio"
            accessibilityLabel={o.spoken ?? o.label}
            accessibilityState={{ selected: on, checked: on }}
          >
            {o.icon && <Icon name={o.icon} size={20} color={ink} />}
            {o.label !== "" && (
              <RNText
                style={[TYPE.small, { color: ink }]}
                maxFontSizeMultiplier={1.3}
              >
                {o.label}
              </RNText>
            )}
          </Pressable>
        );
      })}
    </View>
  );
}

export function Field({
  label,
  icon,
  right,
  error,
  style,
  ...input
}: TextInputProps & {
  label: string;
  icon?: IconName | undefined;
  right?: ReactNode | undefined;
  error?: string | null | undefined;
}) {
  const room = useRoom();
  const [on, setOn] = useState(false);
  return (
    <View style={{ gap: 6 }}>
      <View
        style={[
          styles.field,
          {
            backgroundColor: room.pad,
            borderColor: error ? HEAT : on ? room.ink : room.pad,
          },
          input.multiline && { alignItems: "flex-start", paddingTop: 6 },
        ]}
      >
        {icon && (
          <View style={input.multiline ? { paddingTop: 10 } : undefined}>
            <Icon name={icon} size={21} color={room.soft} />
          </View>
        )}
        <TextInput
          accessibilityLabel={label}
          placeholder={label}
          placeholderTextColor={room.soft}
          selectionColor={room.ink}
          cursorColor={room.ink}
          maxFontSizeMultiplier={1.4}
          {...input}
          onFocus={(e) => {
            setOn(true);
            input.onFocus?.(e);
          }}
          onBlur={(e) => {
            setOn(false);
            input.onBlur?.(e);
          }}
          style={[
            TYPE.text,
            styles.input,
            { color: room.ink },
            // The box shows focus itself.
            { outlineStyle: "none" } as unknown as TextStyle,
            style,
          ]}
        />
        {right}
      </View>
      {error ? <Wrong>{error}</Wrong> : null}
    </View>
  );
}

/** What went wrong, in words. The one place a sentence earns its room. */
export function Wrong({ children }: { children: string }) {
  return (
    <T tone="heat" accessibilityRole="alert" accessibilityLiveRegion="polite">
      {children}
    </T>
  );
}

// --- places ------------------------------------------------------------------

/**
 * A panel that comes up over the stage. Throw it down, tap outside, or go back
 * to close it. Everything about one thing (a set, a lift, a routine) is in one
 * of these, so nothing hides behind a long press alone.
 */
export function Sheet({
  visible,
  onClose,
  title,
  pinned,
  children,
}: {
  visible: boolean;
  onClose: () => void;
  title?: string | undefined;
  /** Stays put above the part that scrolls. Dials go here, so dragging one never scrolls. */
  pinned?: ReactNode | undefined;
  children: ReactNode;
}) {
  const room = useRoom();
  const { bottom } = useSafeAreaInsets();
  const { height } = useWindowDimensions();
  const y = useRef(new Animated.Value(height)).current;
  const [mounted, setMounted] = useState(visible);
  const last = useRef({ children, pinned });
  if (visible) last.current = { children, pinned };
  useEffect(() => {
    if (visible) {
      setMounted(true);
      if (stage.calm) y.setValue(0);
      else
        Animated.spring(y, {
          toValue: 0,
          speed: 18,
          bounciness: 5,
          useNativeDriver: true,
        }).start();
      return;
    }
    if (stage.calm) return setMounted(false);
    // Opened again before it finished closing: that ending no longer counts.
    let closing = true;
    Animated.timing(y, {
      toValue: height,
      duration: 180,
      useNativeDriver: true,
    }).start(() => closing && setMounted(false));
    return () => {
      closing = false;
    };
  }, [visible, height, y]);
  const close = useRef(onClose);
  close.current = onClose;
  const pan = useRef(
    PanResponder.create({
      // A Modal takes every touch nobody claims at the start, and never gives it back.
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: (_, g) => g.dy > 6 && g.dy > Math.abs(g.dx),
      onPanResponderMove: (_, g) => y.setValue(Math.max(0, g.dy)),
      onPanResponderRelease: (_, g) => {
        if (g.dy > 90 || g.vy > 0.8) {
          Haptic.tick();
          close.current();
        } else
          Animated.spring(y, {
            toValue: 0,
            speed: 20,
            bounciness: 6,
            useNativeDriver: true,
          }).start();
      },
    }),
  ).current;
  if (!mounted && !visible) return null;
  return (
    <Modal
      visible
      transparent
      animationType="none"
      onRequestClose={onClose}
      statusBarTranslucent
    >
      <GestureHandlerRootView style={styles.fill}>
        <RoomContext value={room}>
          <Pressable
            style={[
              StyleSheet.absoluteFill,
              { backgroundColor: room.shadow, opacity: 0.6 },
            ]}
            onPress={onClose}
            accessibilityRole="button"
            accessibilityLabel="Close"
          />
          <Animated.View
            style={[
              styles.sheet,
              {
                backgroundColor: room.floor,
                paddingBottom: 20 + bottom,
                maxHeight: height * 0.86,
                transform: [{ translateY: y }],
              },
            ]}
          >
            <View {...pan.panHandlers} style={styles.grab}>
              <View style={[styles.grabber, { backgroundColor: room.ink }]} />
              {title ? (
                <T as="title" numberOfLines={2} accessibilityRole="header">
                  {title}
                </T>
              ) : null}
            </View>
            {last.current.pinned}
            <ScrollView
              style={styles.sheetScroll}
              keyboardShouldPersistTaps="handled"
              contentContainerStyle={{ gap: 10, paddingBottom: 4 }}
              bounces={false}
            >
              {last.current.children}
            </ScrollView>
          </Animated.View>
        </RoomContext>
      </GestureHandlerRootView>
    </Modal>
  );
}

/** One thing to do, inside a sheet or a list. */
export function Act({
  icon,
  label,
  onPress,
  danger = false,
  selected,
  disabled,
  right,
  spoken,
  hint,
  busy,
}: {
  icon?: IconName | undefined;
  label: string;
  onPress: () => void;
  danger?: boolean | undefined;
  selected?: boolean | undefined;
  disabled?: boolean | undefined;
  right?: string | undefined;
  spoken?: string | undefined;
  hint?: string | undefined;
  busy?: boolean | undefined;
}) {
  const room = useRoom();
  const ink = selected ? room.onSolid : danger ? room.heatInk : room.ink;
  return (
    <Press
      label={spoken ?? label}
      hint={hint}
      onPress={onPress}
      selected={selected}
      disabled={disabled}
      busy={busy}
      give={0.97}
      style={[
        styles.act,
        { backgroundColor: selected ? room.solid : room.pad },
      ]}
    >
      {icon && <Icon name={icon} color={ink} size={22} />}
      <RNText
        style={[TYPE.num, { color: ink, flex: 1, fontSize: 17 }]}
        numberOfLines={2}
      >
        {label}
      </RNText>
      {busy ? <ActivityIndicator color={ink} /> : null}
      {right ? (
        <RNText style={[TYPE.small, { color: selected ? ink : room.soft }]}>
          {right}
        </RNText>
      ) : null}
      {selected && <Icon name="check" color={ink} size={20} />}
    </Press>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  off: { opacity: 0.42 },
  bar: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 12,
    paddingHorizontal: 22,
  },
  token: {
    minHeight: 44,
    minWidth: 44,
    borderRadius: 22,
    paddingHorizontal: 15,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 7,
  },
  pick: {
    flexDirection: "row",
    borderRadius: 24,
    overflow: "hidden",
    minHeight: 48,
  },
  pickAt: {
    position: "absolute",
    top: 0,
    bottom: 0,
    left: 0,
    borderRadius: 24,
  },
  pickCell: {
    flex: 1,
    minHeight: 48,
    flexDirection: "row",
    gap: 6,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 4,
  },
  field: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    borderRadius: 22,
    borderWidth: 2.5,
    paddingLeft: 16,
    paddingRight: 8,
    minHeight: 58,
  },
  input: { flex: 1, paddingVertical: 12, minWidth: 0 },
  sheet: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    borderTopLeftRadius: 36,
    borderTopRightRadius: 36,
    paddingHorizontal: 18,
  },
  sheetScroll: { flexGrow: 0, flexShrink: 1 },
  grab: { paddingTop: 12, paddingBottom: 14, gap: 14 },
  grabber: {
    width: 44,
    height: 5,
    borderRadius: 3,
    alignSelf: "center",
    opacity: 0.35,
  },
  act: {
    flexDirection: "row",
    alignItems: "center",
    gap: 14,
    minHeight: 58,
    borderRadius: 22,
    paddingHorizontal: 18,
    paddingVertical: 10,
  },
});
