import { useMemo, useState } from "react";
import { Pressable, useWindowDimensions, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Glyph } from "@/iron/glyph";
import { PLATES } from "@/iron/load";
import { BAR_ROT } from "@/iron/loader";
import { type NodeSpec, stage } from "@/iron/stage";
import { usePan } from "@/iron/use-pan";
import { useLooseStage } from "@/iron/use-stage";
import { Haptic } from "@/ui/haptic";
import { Text, themedStyles, useColors } from "@/ui/theme";

/** An empty bar and one plate. Put it on and you're in: that's the app. */
export function Splash({ onGetStarted }: { onGetStarted: () => void }) {
  const styles = useStyles();
  const c = useColors();
  const { width, height } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const [on, setOn] = useState(false);
  const blue = PLATES.kg[1] as (typeof PLATES)["kg"][0];
  const cy = height * 0.4;
  const size = Math.min(150, width * 0.36);
  const home = useMemo(
    () => [width / 2, height - insets.bottom - 150, 60] as const,
    [width, height, insets.bottom],
  );
  const nodes = useMemo(
    (): NodeSpec[] => [
      {
        id: "bar",
        model: { kind: "bar", label: "20" },
        pos: [width * 0.36, cy, 0],
        rot: BAR_ROT,
        size,
        from: { pos: [width * 0.36, -300, 0] },
        shadow: { y: cy + size * 1.4, w: size * 1.7 },
      },
      {
        id: "first",
        model: { kind: "plate", spec: blue },
        pos: on ? [width * 0.36 + 4, cy, 0] : home,
        rot: on ? BAR_ROT : [0, -0.7, 0],
        size: on ? size : 88,
        heft: 0.6,
        from: { pos: [width / 2, height + 200, 60] },
      },
    ],
    [width, height, cy, size, blue, on, home],
  );
  useLooseStage(nodes);
  const load = () => {
    if (on) return;
    setOn(true);
    Haptic.plateOn(0.8);
    setTimeout(onGetStarted, stage.reduced ? 0 : 750);
  };
  const drag = usePan({
    axis: "any",
    onStart: () => Haptic.lift(0.6),
    onMove: ({ dx, dy }) =>
      stage.hold("first", {
        pos: [home[0] + dx, home[1] + dy, 160],
        rot: BAR_ROT,
      }),
    onEnd: ({ dy }, cancelled) => {
      stage.release("first");
      if (!cancelled && dy < -110) load();
    },
  });
  return (
    <View style={styles.flex}>
      <Text
        style={[styles.name, { marginTop: insets.top + 24 }]}
        accessibilityRole="header"
      >
        lite
      </Text>
      <View style={styles.flex} />
      <View {...drag} style={[styles.plate, { height: 250 + insets.bottom }]}>
        <Pressable
          onPress={load}
          accessibilityRole="button"
          accessibilityLabel="Get started"
          accessibilityHint="Loads the first plate"
          style={styles.press}
        >
          {!on && <Glyph name="up" size={40} color={c.text} weight={3.2} />}
        </Pressable>
      </View>
    </View>
  );
}

const useStyles = themedStyles(() => ({
  flex: { flex: 1 },
  name: {
    fontSize: 148,
    lineHeight: 150,
    fontWeight: "800",
    paddingHorizontal: 24,
  },
  plate: { alignSelf: "stretch" },
  press: { flex: 1, alignItems: "center" },
}));
