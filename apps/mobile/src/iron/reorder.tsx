import { type ReactNode, useEffect, useRef, useState } from "react";
import { Animated, View } from "react-native";
import { useReduceMotion } from "@/friends/components";
import { Haptic } from "@/ui/haptic";
import { useColors } from "@/ui/theme";
import { Glyph } from "./glyph";
import { usePan } from "./use-pan";

/**
 * Rows you pick up by the grip and slot somewhere else. Each place it passes
 * clicks. Screen readers get move up and move down on the grip instead.
 */
export function Reorder<T>({
  items,
  keyOf,
  nameOf,
  rowHeight,
  render,
  onMove,
}: {
  items: readonly T[];
  keyOf: (item: T) => string;
  nameOf: (item: T) => string;
  rowHeight: number;
  render: (item: T, index: number) => ReactNode;
  onMove: (from: number, to: number) => void;
}) {
  const [drag, setDrag] = useState<{ from: number; to: number } | null>(null);
  const y = useRef(new Animated.Value(0)).current;
  return (
    <View>
      {items.map((item, i) => {
        const lifted = drag?.from === i;
        // The rows it passed shuffle over by one.
        const shift =
          !drag || lifted
            ? 0
            : i > drag.from && i <= drag.to
              ? -rowHeight
              : i < drag.from && i >= drag.to
                ? rowHeight
                : 0;
        return (
          <Row
            key={keyOf(item)}
            shift={shift}
            y={lifted ? y : null}
            height={rowHeight}
            grip={
              <Grip
                index={i}
                count={items.length}
                name={nameOf(item)}
                rowHeight={rowHeight}
                y={y}
                onDrag={setDrag}
                onMove={onMove}
              />
            }
          >
            {render(item, i)}
          </Row>
        );
      })}
    </View>
  );
}

function Row({
  shift,
  y,
  height,
  grip,
  children,
}: {
  shift: number;
  y: Animated.Value | null;
  height: number;
  grip: ReactNode;
  children: ReactNode;
}) {
  const reduce = useReduceMotion() !== false;
  const at = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    if (shift === 0 || reduce) return at.setValue(shift);
    Animated.spring(at, {
      toValue: shift,
      stiffness: 360,
      damping: 30,
      mass: 1,
      useNativeDriver: true,
    }).start();
  }, [shift, at, reduce]);
  return (
    <Animated.View
      style={{
        height,
        flexDirection: "row",
        alignItems: "center",
        zIndex: y ? 2 : 0,
        transform: [{ translateY: y ?? at }, { scale: y ? 1.03 : 1 }],
      }}
    >
      {grip}
      <View style={{ flex: 1 }}>{children}</View>
    </Animated.View>
  );
}

function Grip({
  index,
  count,
  name,
  rowHeight,
  y,
  onDrag,
  onMove,
}: {
  index: number;
  count: number;
  name: string;
  rowHeight: number;
  y: Animated.Value;
  onDrag: (d: { from: number; to: number } | null) => void;
  onMove: (from: number, to: number) => void;
}) {
  const c = useColors();
  const to = useRef(index);
  const pan = usePan({
    axis: "y",
    onStart: () => {
      to.current = index;
      y.setValue(0);
      Haptic.lift(0.3);
      onDrag({ from: index, to: index });
    },
    onMove: ({ dy }) => {
      y.setValue(dy);
      const next = Math.min(
        count - 1,
        Math.max(0, index + Math.round(dy / rowHeight)),
      );
      if (next === to.current) return;
      to.current = next;
      Haptic.click();
      onDrag({ from: index, to: next });
    },
    onEnd: (_m, cancelled) => {
      onDrag(null);
      y.setValue(0);
      if (cancelled || to.current === index) return;
      Haptic.plateOn(0.3);
      onMove(index, to.current);
    },
  });
  return (
    <View
      {...pan}
      accessible
      accessibilityRole="adjustable"
      accessibilityLabel={`Move ${name}`}
      accessibilityValue={{ text: `${index + 1} of ${count}` }}
      accessibilityActions={[
        ...(index > 0 ? [{ name: "decrement", label: `Move ${name} up` }] : []),
        ...(index < count - 1
          ? [{ name: "increment", label: `Move ${name} down` }]
          : []),
      ]}
      onAccessibilityAction={(e) => {
        const by = e.nativeEvent.actionName === "increment" ? 1 : -1;
        const next = index + by;
        if (next >= 0 && next < count) onMove(index, next);
      }}
      style={{
        width: 44,
        height: rowHeight,
        alignItems: "center",
        justifyContent: "center",
        marginLeft: -12,
      }}
    >
      <Glyph name="grip" size={24} color={c.muted} />
    </View>
  );
}
