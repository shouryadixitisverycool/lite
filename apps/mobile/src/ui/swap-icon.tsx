import { useEffect, useState } from "react";
import { Animated, View } from "react-native";
import { Icon, type IconName } from "./icon";
import { useReduceMotion } from "./reduce-motion";
import { type Colors, themedStyles } from "./theme";

const SWAP_MS = 180;

interface Swap {
  name: IconName | null;
  old: IconName | null;
  /** 0 is the old icon and 1 the new one. */
  turn: Animated.Value;
}

/**
 * An icon that turns into another when `name` changes: the old one shrinks away
 * while the new one grows. With reduced motion, and from no icon (null), it
 * changes at once.
 */
export function SwapIcon({
  name,
  color,
}: {
  name: IconName | null;
  color: keyof Colors;
}) {
  const styles = useStyles();
  const still = useReduceMotion() !== false;
  const [swap, setSwap] = useState<Swap>(() => ({
    name,
    old: null,
    turn: new Animated.Value(1),
  }));
  // Set while rendering, so the new icon never shows at full size for a frame.
  if (swap.name !== name) {
    const old = still ? null : swap.name;
    setSwap({ name, old, turn: new Animated.Value(old ? 0 : 1) });
  }
  const { old, turn } = swap;
  useEffect(() => {
    if (!old) return;
    const run = Animated.timing(turn, {
      toValue: 1,
      duration: SWAP_MS,
      useNativeDriver: true,
    });
    run.start();
    return () => run.stop();
  }, [old, turn]);
  const gone = turn.interpolate({ inputRange: [0, 1], outputRange: [1, 0] });
  return (
    <View style={styles.box}>
      {old && (
        <Animated.View
          style={[styles.icon, { opacity: gone, transform: [{ scale: gone }] }]}
        >
          <Icon name={old} color={color} />
        </Animated.View>
      )}
      {swap.name && (
        <Animated.View
          style={[styles.icon, { opacity: turn, transform: [{ scale: turn }] }]}
        >
          <Icon name={swap.name} color={color} />
        </Animated.View>
      )}
    </View>
  );
}

const useStyles = themedStyles(() => ({
  box: { width: 24, height: 24 },
  icon: { position: "absolute", top: 0, left: 0 },
}));
