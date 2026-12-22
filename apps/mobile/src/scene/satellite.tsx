import { usePathname, useRouter } from "expo-router";
import { Pressable, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import Svg, { Path, Rect } from "react-native-svg";
import { HUES } from "@/space/muscles";
import { Haptic } from "@/ui/haptic";
import { Text, themedStyles, useColors } from "@/ui/theme";
import { useRestClock } from "@/workout/rest";
import { useActive } from "@/workout/session";

/**
 * Your set, still hanging there while you look at something else. It comes
 * down as the rest runs out, like the big one, and a tap drops you back into
 * it. Only on screens outside the space, which shows the workout itself.
 */
export function Satellite() {
  const styles = useStyles();
  const c = useColors();
  const path = usePathname();
  const router = useRouter();
  const { bottom } = useSafeAreaInsets();
  const { session, rest } = useActive();
  const clock = useRestClock(rest);
  if (!session || path === "/") return null;
  const hue = HUES[session.current?.entry.group ?? "other"];
  const lift = clock ? 4 + Math.min(1, clock.left / 180) * 18 : 0;
  return (
    <Pressable
      onPress={() => {
        Haptic.zoomIn();
        router.dismissTo({
          pathname: "/",
          params: { at: "set", n: Date.now() },
        });
      }}
      accessibilityRole="button"
      accessibilityLabel={`Back to your workout${clock ? `, rest ${clock.label}` : ""}`}
      style={[styles.root, { bottom: 14 + bottom }]}
    >
      {clock && (
        <Text
          style={[styles.time, clock.phase === "over" && { color: c.error }]}
          maxFontSizeMultiplier={1}
        >
          {clock.label}
        </Text>
      )}
      <Svg width={42} height={58}>
        <Rect x={0} y={52} width={42} height={4} fill={c.text} />
        <Path d={`M4 ${28 - lift}l6 -6h28l-6 6z`} fill={hue.top} />
        <Path d={`M32 ${28 - lift}l6 -6v24l-6 6z`} fill={hue.side} />
        <Rect x={4} y={28 - lift} width={28} height={24} fill={hue.front} />
      </Svg>
      <View />
    </Pressable>
  );
}

const useStyles = themedStyles((c) => ({
  root: {
    position: "absolute",
    right: 14,
    height: 66,
    minWidth: 60,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 9,
    backgroundColor: c.surface,
    borderRadius: 7,
    borderBottomWidth: 5,
    borderBottomColor: c.secondary,
  },
  time: { fontSize: 28, fontWeight: "800", fontVariant: ["tabular-nums"] },
}));
