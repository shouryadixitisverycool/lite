import { type Href, usePathname, useRouter } from "expo-router";
import { StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import Svg, { Circle } from "react-native-svg";
import { HEAT } from "@/stage/people";
import { InRoom, Press, T, useRoom } from "@/ui/kit";
import { useCrew } from "./crew-store";
import { useDocked } from "./dock";
import { MiniBody } from "./mini";
import { useRest } from "./rest";
import { useWorkout } from "./workout-store";

/** Screens with their own way back to the workout, or none to offer. */
const QUIET = new Set(["/", "/workout"]);

/** The way back into a running workout from anywhere: your own body, still counting your rest. */
export function WorkoutPuck() {
  const path = usePathname();
  const { view } = useWorkout();
  const { me } = useCrew();
  if (!view || QUIET.has(path)) return null;
  return (
    <InRoom person={me}>
      <Puck />
    </InRoom>
  );
}

function Puck() {
  const router = useRouter();
  const room = useRoom();
  const { bottom } = useSafeAreaInsets();
  const { me, heatOf } = useCrew();
  const { view } = useWorkout();
  const rest = useRest();
  const docked = useDocked();
  const sets = view?.entries.flatMap((e) => e.sets) ?? [];
  const done = sets.filter((s) => s.completedAt !== null).length;
  const text = rest?.label ?? `${done}/${sets.length}`;
  const r = 27;
  const round = 2 * Math.PI * r;
  return (
    <View style={[styles.at, { bottom: bottom + (docked ? 112 : 14) }]}>
      <Press
        label={
          rest
            ? `Back to your workout, rest ${rest.label}`
            : `Back to your workout, ${done} of ${sets.length} sets done`
        }
        haptic="arrive"
        onPress={() => router.dismissTo("/workout" as Href)}
        style={[styles.puck, { backgroundColor: room.solid }]}
      >
        <View style={[styles.ring, { backgroundColor: room.wall }]}>
          <Svg width={60} height={60} style={StyleSheet.absoluteFill}>
            <Circle
              cx={30}
              cy={30}
              r={r}
              stroke={HEAT}
              strokeWidth={5}
              fill="none"
              strokeDasharray={`${round}`}
              strokeDashoffset={
                round *
                (1 -
                  (rest ? rest.left : sets.length > 0 ? done / sets.length : 0))
              }
              transform="rotate(-90 30 30)"
            />
          </Svg>
          <MiniBody person={me} heat={heatOf(me.id)} size={42} />
        </View>
        <T as="title" tone="onSolid">
          {text}
        </T>
      </Press>
    </View>
  );
}

const styles = StyleSheet.create({
  at: { position: "absolute", right: 14, pointerEvents: "box-none" },
  puck: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    borderRadius: 36,
    padding: 6,
    paddingRight: 20,
  },
  ring: {
    width: 60,
    height: 60,
    borderRadius: 30,
    alignItems: "center",
    justifyContent: "center",
  },
});
