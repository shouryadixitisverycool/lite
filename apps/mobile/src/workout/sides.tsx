import type { Sides, WeightUnit } from "@lite/core";
import {
  AccessibilityInfo,
  ScrollView,
  useWindowDimensions,
  View,
} from "react-native";
import { Haptic } from "@/ui/haptic";
import { Pressable } from "@/ui/pressable";
import { Text, themedStyles } from "@/ui/theme";
import { ActionSheet } from "./components";
import type { WeightReps } from "./logic";
import { sidesMath } from "./sides-logic";

const NAMES: Record<Sides, string> = { 1: "Once", 2: "Both sides" };

/** A person, whole when a set counts once and split down the middle when each side counts. */
function Body(props: { sides: Sides; size: number; color: string }) {
  const { sides, size, color } = props;
  const half = (left: boolean) => {
    const r = size / 2;
    const head = size * 0.2;
    const outer = left ? "Left" : "Right";
    return (
      <View style={{ alignItems: left ? "flex-end" : "flex-start" }}>
        <View
          style={{
            width: head,
            height: head * 2,
            marginBottom: size * 0.08,
            backgroundColor: color,
            [`borderTop${outer}Radius`]: head,
            [`borderBottom${outer}Radius`]: head,
          }}
        />
        <View
          style={{
            width: size * 0.4,
            height: size * 0.5,
            backgroundColor: color,
            [`borderTop${outer}Radius`]: r * 0.7,
            [`borderBottom${outer}Radius`]: size * 0.08,
          }}
        />
      </View>
    );
  };
  return (
    <View
      accessible={false}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{
        height: size,
        flexDirection: "row",
        alignItems: "center",
        gap: sides === 2 ? Math.max(2, size * 0.12) : 0,
      }}
    >
      {half(true)}
      {half(false)}
    </View>
  );
}

/**
 * Beside an exercise's name: "×2" filled when volume counts both sides, a quiet
 * "×1" when it doesn't. A tap opens the choice, and holding it switches at once,
 * as holding a set's number does for its type.
 */
export function SidesPill(props: {
  name: string;
  sides: Sides;
  onPress(): void;
  /** Saves the other choice. Resolves false if that failed. */
  onSwitch(): Promise<boolean>;
}) {
  const styles = useStyles();
  const both = props.sides === 2;
  const switchNow = async () => {
    Haptic.tick();
    // The sheet says what's picked. A hold has only this.
    if (await props.onSwitch())
      AccessibilityInfo.announceForAccessibility(
        `Volume counts ${both ? "once" : "both sides"}`,
      );
  };
  return (
    <Pressable
      haptic="tap"
      onPress={props.onPress}
      onLongPress={() => void switchNow()}
      accessibilityRole="button"
      accessibilityLabel={`${props.name}, volume counts ${both ? "both sides" : "once"}`}
      accessibilityHint="Opens the choice. Hold to switch."
      style={styles.touch}
    >
      <View style={[styles.pill, both && styles.pillOn]}>
        <Body
          sides={props.sides}
          size={16}
          color={(both ? styles.onPrimary.color : styles.quiet.color) as string}
        />
        <Text style={[styles.pillText, both ? styles.onPrimary : styles.quiet]}>
          ×{props.sides}
        </Text>
      </View>
    </Pressable>
  );
}

/** The two choices side by side, each with what a set then counts for. */
export function SidesPicker(props: {
  value: Sides;
  onChange(sides: Sides): void;
  /** The set to do the sum with. Without one the cards say "×1" and "×2". */
  example?: WeightReps | null;
  unit: WeightUnit;
}) {
  const styles = useStyles();
  const stacked = useWindowDimensions().fontScale > 1.3;
  return (
    <View
      style={[styles.cards, stacked && styles.stacked]}
      accessibilityRole="radiogroup"
      accessibilityLabel="Volume counts"
    >
      {([1, 2] as const).map((sides) => {
        const on = sides === props.value;
        const ink = on && styles.onPrimary;
        const math = props.example
          ? sidesMath(props.example, sides, props.unit)
          : null;
        return (
          <Pressable
            key={sides}
            haptic="tick"
            onPress={() => props.onChange(sides)}
            accessibilityRole="radio"
            accessibilityState={{ checked: on }}
            accessibilityLabel={[
              NAMES[sides],
              math ? `${math.sum} is ${math.total}` : `times ${sides}`,
            ].join(", ")}
            style={[
              styles.card,
              stacked ? styles.cardStacked : styles.cardBeside,
              on && styles.cardOn,
            ]}
          >
            <Body
              sides={sides}
              size={44}
              color={(on ? styles.onPrimary : styles.ink).color as string}
            />
            <Text style={[styles.strong, ink]}>{NAMES[sides]}</Text>
            <Text role="value" style={[styles.centre, ink]}>
              {math ? math.total : `×${sides}`}
            </Text>
            {math && (
              <Text role="small" style={[styles.centre, ink]}>
                {math.sum}
              </Text>
            )}
          </Pressable>
        );
      })}
    </View>
  );
}

/** The sheet a pill opens, for a running or a finished workout. */
export function SidesSheet(props: {
  /** Null while it's closed. */
  open: { name: string; sides: Sides; example: WeightReps | null } | null;
  unit: WeightUnit;
  onChange(sides: Sides): void;
  onClose(): void;
}) {
  const styles = useStyles();
  const { open } = props;
  return (
    <ActionSheet
      visible={open !== null}
      title={open?.name ?? ""}
      subtitle="Volume counts"
      actions={[]}
      onClose={props.onClose}
    >
      {open && (
        // Large text on a short screen scrolls, so Cancel stays in reach.
        <ScrollView style={styles.scroll} bounces={false}>
          <SidesPicker
            value={open.sides}
            example={open.example}
            unit={props.unit}
            onChange={(sides) => {
              props.onClose();
              props.onChange(sides);
            }}
          />
        </ScrollView>
      )}
    </ActionSheet>
  );
}

const useStyles = themedStyles((c, dark) => ({
  // 48 to touch around a small pill.
  touch: { minWidth: 48, minHeight: 48, justifyContent: "center" },
  pill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    minHeight: 30,
    paddingHorizontal: 8,
    borderRadius: 8,
    borderWidth: 1.5,
    borderColor: dark ? c.secondary : c.line,
  },
  pillOn: { backgroundColor: c.primary, borderColor: c.primary },
  pillText: { fontSize: 14, fontWeight: "600" },
  quiet: { color: c.muted },
  ink: { color: c.text },
  onPrimary: { color: c.onPrimary },
  strong: { fontWeight: "600", textAlign: "center" },
  centre: { textAlign: "center" },
  scroll: { flexGrow: 0, flexShrink: 1 },
  cards: { flexDirection: "row", gap: 8, marginTop: 12 },
  stacked: { flexDirection: "column" },
  cardBeside: { flex: 1 },
  cardStacked: { alignSelf: "stretch" },
  card: {
    alignItems: "center",
    gap: 4,
    paddingVertical: 16,
    paddingHorizontal: 8,
    borderRadius: 8,
    borderWidth: 1.5,
    borderColor: dark ? c.secondary : c.line,
    backgroundColor: dark ? c.secondary : undefined,
  },
  cardOn: { backgroundColor: c.primary, borderColor: c.primary },
}));
