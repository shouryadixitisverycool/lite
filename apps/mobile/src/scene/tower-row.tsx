import type { Uuid } from "@lite/core";
import type { ComponentRef } from "react";
import { useRef } from "react";
import { Pressable, View } from "react-native";
import Svg, { Path, Rect } from "react-native-svg";
import { countLabel } from "@/friends/stats";
import { GROUPS, HUES } from "@/space/muscles";
import { growFrom } from "@/space/origin";
import { Text, themedStyles, useColors } from "@/ui/theme";
import type { Tower } from "./timeline-data";

/** A workout as its tower, lying on its side: a slab per set. */
export function TowerLine({
  tower,
  detail,
  onPress,
}: {
  tower: Tower;
  detail: string;
  onPress: (id: Uuid) => void;
}) {
  const styles = useStyles();
  const c = useColors();
  const ref = useRef<ComponentRef<typeof View>>(null);
  const slab = Math.min(12, 300 / Math.max(1, tower.sets));
  let x = 0;
  return (
    <Pressable
      ref={ref}
      onPress={() => growFrom(ref, () => onPress(tower.id))}
      accessibilityRole="button"
      accessibilityLabel={`${tower.title || "Workout"}, ${detail}${tower.prs > 0 ? `, ${countLabel(tower.prs, "record")}` : ""}`}
      style={({ pressed }) => [styles.root, pressed && { opacity: 0.5 }]}
    >
      <View style={styles.words}>
        <Text style={styles.title} numberOfLines={1}>
          {tower.title || "Workout"}
        </Text>
        <Text style={styles.detail}>{detail}</Text>
      </View>
      <Svg width={tower.sets * slab + 6} height={26}>
        {tower.segments.map((s, i) => {
          const hue = HUES[GROUPS[s.group] ?? "other"];
          const left = x;
          const w = s.sets * slab;
          x += w;
          return [
            <Rect
              // biome-ignore lint/suspicious/noArrayIndexKey: segments are positional
              key={`f${i}`}
              x={left}
              y={6}
              width={w}
              height={20}
              fill={hue.front}
            />,
            <Path
              // biome-ignore lint/suspicious/noArrayIndexKey: segments are positional
              key={`t${i}`}
              d={`M${left} 6l6 -6h${w}l-6 6z`}
              fill={hue.top}
            />,
            s.prs > 0 ? (
              <Rect
                // biome-ignore lint/suspicious/noArrayIndexKey: segments are positional
                key={`p${i}`}
                x={left + w - Math.max(3, slab * 0.4)}
                y={6}
                width={Math.max(3, slab * 0.4)}
                height={20}
                fill={c.pr}
              />
            ) : null,
          ];
        })}
      </Svg>
    </Pressable>
  );
}

const useStyles = themedStyles((c) => ({
  root: { minHeight: 72, justifyContent: "center", gap: 4, paddingVertical: 8 },
  words: { flexDirection: "row", alignItems: "baseline", gap: 12 },
  title: { flexShrink: 1, fontSize: 23, lineHeight: 26, fontWeight: "800" },
  detail: { fontSize: 18, color: c.muted, fontWeight: "600" },
}));
