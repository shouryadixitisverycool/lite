import type { WeightUnit } from "@lite/core";
import { Pressable, View } from "react-native";
import { Box } from "@/space/box";
import { Haptic } from "@/ui/haptic";
import { Text, themedStyles, useColors } from "@/ui/theme";

// One of each, to scale: a pound has 0.45 of a kilogram's volume, so 0.77 of its side.
const UNITS: { unit: WeightUnit; name: string; side: number }[] = [
  { unit: "kg", name: "Kilograms", side: 104 },
  { unit: "lb", name: "Pounds", side: 80 },
];

/** The unit you lift in, as the thing itself. The one you use is solid. */
export function Masses({
  unit,
  onPick,
}: {
  unit: WeightUnit;
  onPick: (unit: WeightUnit) => void;
}) {
  const styles = useStyles();
  const c = useColors();
  return (
    <View style={styles.ground} accessibilityLabel="Weight unit">
      {UNITS.map((u) => {
        const on = u.unit === unit;
        return (
          <Pressable
            key={u.unit}
            onPress={() => {
              if (on) return;
              Haptic.land();
              onPick(u.unit);
            }}
            accessibilityRole="button"
            accessibilityLabel={u.name}
            accessibilityState={{ selected: on }}
            style={styles.mass}
          >
            <Box
              w={u.side}
              h={u.side}
              deep={u.side * 0.2}
              {...(on
                ? { faces: { front: c.primary, top: c.muted, side: c.muted } }
                : { hollow: c.muted })}
            >
              <Text
                style={{
                  fontSize: u.side * 0.42,
                  fontWeight: "800",
                  color: on ? c.onPrimary : c.muted,
                }}
                maxFontSizeMultiplier={1}
              >
                {u.unit}
              </Text>
            </Box>
          </Pressable>
        );
      })}
    </View>
  );
}

/** What sync still has to put down. Hollow and off the ground until the server has it. */
export function Landing({
  waiting,
  tone,
}: {
  /** Changes not on the server. */
  waiting: number;
  tone: "ok" | "error" | "waiting" | "busy";
}) {
  const c = useColors();
  const color = tone === "error" ? c.error : tone === "ok" ? c.success : c.text;
  const solid = tone === "ok";
  const n = solid ? 1 : Math.min(3, Math.max(1, waiting));
  return (
    <View
      style={{
        height: 48,
        minWidth: 48,
        flexDirection: "row",
        alignItems: "flex-end",
        gap: 4,
        borderBottomWidth: 4,
        borderBottomColor: c.text,
        paddingHorizontal: 4,
        paddingBottom: solid ? 0 : 12,
      }}
    >
      {Array.from({ length: n }, (_, i) => (
        <Box
          // biome-ignore lint/suspicious/noArrayIndexKey: they're all the same
          key={i}
          w={solid ? 30 : 20}
          h={solid ? 30 : 20}
          deep={solid ? 8 : 6}
          {...(solid
            ? { faces: { front: color, top: color, side: c.muted } }
            : { hollow: color })}
        />
      ))}
    </View>
  );
}

const useStyles = themedStyles((c) => ({
  ground: {
    flexDirection: "row",
    alignItems: "flex-end",
    justifyContent: "center",
    gap: 36,
    marginHorizontal: -20,
    borderBottomWidth: 4,
    borderBottomColor: c.text,
  },
  mass: { marginBottom: -1 },
}));
