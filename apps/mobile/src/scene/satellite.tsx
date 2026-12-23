import { useGlobalSearchParams, usePathname, useRouter } from "expo-router";
import { Pressable } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import Svg, { Path, Rect } from "react-native-svg";
import { HUES, type MuscleGroup } from "@/space/muscles";
import { Haptic } from "@/ui/haptic";
import { Text, themedStyles, useColors } from "@/ui/theme";
import { useRestClock } from "@/workout/rest";
import { useActive } from "@/workout/session";
import { toWorkout } from "./to-workout";

/** Width it takes from the right end of a page's footer. */
const ROOM = 72;

/** Whether it's out: a workout is open, and this page isn't already part of it. */
function useOut(): boolean {
  const path = usePathname();
  const { workoutId } = useGlobalSearchParams<{ workoutId?: string }>();
  const { session } = useActive();
  // Picking for the workout, the way back goes to it anyway.
  const picking = path.startsWith("/exercises") && !!workoutId;
  return !!session && path !== "/" && !picking;
}

/** Room a page's footer leaves for it. */
export const useSatelliteRoom = () => (useOut() ? ROOM : 0);

/**
 * Your set, still hanging there while you look at something else. It comes
 * down as the rest runs out, like the big one, and a tap drops you back into
 * it. Only on screens outside the space, which shows the workout itself.
 */
export function Satellite() {
  const styles = useStyles();
  const c = useColors();
  const out = useOut();
  const router = useRouter();
  const { bottom } = useSafeAreaInsets();
  const { session, rest } = useActive();
  const clock = useRestClock(rest);
  if (!session || !out) return null;
  return (
    <Pressable
      onPress={() => {
        Haptic.zoomIn();
        router.dismissTo(toWorkout());
      }}
      accessibilityRole="button"
      accessibilityLabel={`Back to your workout${clock ? `, rest ${clock.label}` : ""}`}
      style={[styles.root, { bottom: 14 + bottom }]}
    >
      <HangingBlock
        group={session.current?.entry.group ?? "other"}
        left={clock ? clock.left : null}
        size={clock ? 30 : 42}
      />
      {clock && (
        <Text
          style={[styles.time, clock.phase === "over" && { color: c.error }]}
          maxFontSizeMultiplier={1}
        >
          {clock.label}
        </Text>
      )}
    </Pressable>
  );
}

/** The set you're on as a small block, hanging higher the more rest is left. */
export function HangingBlock({
  group,
  left,
  size = 42,
}: {
  group: MuscleGroup;
  /** Seconds of rest left, or null when there's no rest. */
  left: number | null;
  size?: number;
}) {
  const c = useColors();
  const hue = HUES[group];
  const lift = left === null ? 0 : 4 + Math.min(1, left / 180) * 18;
  return (
    <Svg width={size} height={(size * 58) / 42} viewBox="0 0 42 58">
      <Rect x={0} y={52} width={42} height={4} fill={c.text} />
      <Path d={`M4 ${28 - lift}l6 -6h28l-6 6z`} fill={hue.top} />
      <Path d={`M32 ${28 - lift}l6 -6v24l-6 6z`} fill={hue.side} />
      <Rect x={4} y={28 - lift} width={28} height={24} fill={hue.front} />
    </Svg>
  );
}

const useStyles = themedStyles((c) => ({
  root: {
    position: "absolute",
    right: 14,
    height: 66,
    width: ROOM - 10,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: c.surface,
    borderRadius: 7,
    borderBottomWidth: 5,
    borderBottomColor: c.secondary,
  },
  time: {
    fontSize: 20,
    lineHeight: 20,
    fontWeight: "800",
    fontVariant: ["tabular-nums"],
  },
}));
