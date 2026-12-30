import type { ExerciseKind } from "@lite/core";
import { View } from "react-native";
import { useLargeText } from "@/ui/large-text";
import { Pressable } from "@/ui/pressable";
import { Text, themedStyles } from "@/ui/theme";

const OWN_KINDS = [
  ["repsOnly", "Just you"],
  ["weightedBodyweight", "Added"],
  ["assistedBodyweight", "Help"],
] as const satisfies readonly (readonly [ExerciseKind, string])[];

/** You lift your own body, with or without a weight. */
export const isOwn = (kind: ExerciseKind): boolean =>
  OWN_KINDS.some(([own]) => own === kind);

export type OwnKind = (typeof OWN_KINDS)[number][0];

/** How a bodyweight exercise is loaded, as three pictures. */
export function OwnWeightPicker({
  value,
  fixed = false,
  label = "Bodyweight",
  kinds,
  onChange,
}: {
  /** Null while nothing is picked. */
  value: ExerciseKind | null;
  /** The kind can't change after saving, so only the picked card stays on. */
  fixed?: boolean;
  label?: string;
  /** Only these cards. */
  kinds?: readonly OwnKind[];
  onChange: (kind: OwnKind) => void;
}) {
  const styles = useStyles();
  const large = useLargeText();
  return (
    <View
      style={[styles.cards, large && styles.cardsLarge]}
      accessibilityRole="radiogroup"
      accessibilityLabel={label}
    >
      {OWN_KINDS.filter(([kind]) => kinds?.includes(kind) ?? true).map(
        ([kind, name]) => {
          const on = kind === value;
          const off = fixed && !on;
          return (
            <Pressable
              key={kind}
              haptic={fixed ? "none" : "tick"}
              disabled={off}
              onPress={() => {
                if (!fixed) onChange(kind);
              }}
              accessibilityRole="radio"
              accessibilityState={{ checked: on, disabled: off }}
              accessibilityLabel={name}
              style={[
                styles.card,
                large && styles.cardLarge,
                on && styles.cardOn,
                off && styles.off,
              ]}
            >
              <Picture kind={kind} on={on} />
              <Text
                style={[
                  styles.name,
                  large && styles.nameLarge,
                  on && styles.nameOn,
                ]}
              >
                {name}
              </Text>
            </Pressable>
          );
        },
      )}
    </View>
  );
}

/** Someone hanging from a bar: alone, with a plate, or in a band. */
function Picture({ kind, on }: { kind: ExerciseKind; on: boolean }) {
  const styles = useStyles();
  const part = (
    left: number,
    top: number,
    width: number,
    height: number,
    borderRadius: number,
  ) => (
    <View
      style={[
        styles.part,
        on && styles.partOn,
        { left, top, width, height, borderRadius },
      ]}
    />
  );
  return (
    <View style={styles.picture}>
      {part(6, 4, 52, 4, 2)}
      {part(16, 8, 5, 24, 2)}
      {part(43, 8, 5, 24, 2)}
      {part(26, 12, 12, 12, 6)}
      {part(16, 27, 32, 7, 3)}
      {part(23, 27, 18, 22, 4)}
      {part(23, 46, 7, 18, 3)}
      {part(34, 46, 7, 18, 3)}
      {kind === "weightedBodyweight" && part(18, 65, 28, 7, 2)}
      {kind === "assistedBodyweight" && (
        <View style={[styles.band, on && styles.bandOn]} />
      )}
    </View>
  );
}

const useStyles = themedStyles((c, dark) => ({
  cards: { flexDirection: "row", gap: 8 },
  card: {
    flex: 1,
    alignItems: "center",
    gap: 10,
    paddingVertical: 16,
    borderRadius: 8,
    borderWidth: 1.5,
    borderColor: dark ? c.secondary : c.line,
    backgroundColor: dark ? c.secondary : undefined,
  },
  // Large text splits a word on a narrow card, so the cards stack with the name beside the picture.
  cardsLarge: { flexDirection: "column" },
  cardLarge: {
    flex: 0,
    flexDirection: "row",
    gap: 16,
    paddingVertical: 8,
    paddingHorizontal: 16,
  },
  cardOn: { backgroundColor: c.primary, borderColor: c.primary },
  off: { opacity: 0.35 },
  name: { fontWeight: "600" },
  nameLarge: { flexShrink: 1 },
  nameOn: { color: c.onPrimary },
  picture: { width: 64, height: 72 },
  part: { position: "absolute", backgroundColor: c.text },
  partOn: { backgroundColor: c.onPrimary },
  band: {
    position: "absolute",
    left: 10,
    top: 6,
    width: 44,
    height: 64,
    borderWidth: 3,
    borderRadius: 20,
    borderColor: c.text,
  },
  bandOn: { borderColor: c.onPrimary },
}));
