import type { DoneAs } from "@lite/core";
import { View } from "react-native";
import { useLargeText } from "@/ui/large-text";
import { Pressable } from "@/ui/pressable";
import { Text, themedStyles } from "@/ui/theme";
import { Body } from "./sides";
import { countsSides, doneAsFor } from "./sides-logic";

/** The question's cards. The last one stands for `left` and `right`, picked under it. */
type Card = "once" | "each" | "leftRight" | "one";

const NAMES: Record<Card, string> = {
  once: "Both sides together",
  each: "The same on each side",
  leftRight: "Left, then right",
  one: "One side only",
};
const DETAILS: Record<Card, string> = {
  once: "Like a barbell. Counts once.",
  each: "Like two dumbbells. Counts twice.",
  leftRight: "You log each side.",
  one: "Counts once.",
};
const SIDES = [
  ["left", "Left"],
  ["right", "Right"],
] as const;

const cardOf = (doneAs: DoneAs): Card =>
  doneAs === "left" || doneAs === "right" ? "one" : doneAs;

/** How you do an exercise, on its edit page (docs/UI.md, "How you do it"). */
export function DoneAsPicker(props: {
  value: DoneAs;
  kind: string;
  /** Also for a tap on the picked card, which says it again. */
  onChange(doneAs: DoneAs): void;
}) {
  const styles = useStyles();
  const large = useLargeText();
  const value = doneAsFor(props.kind, props.value);
  const picked = cardOf(value);
  // Without a weight there's no volume, so counting twice means nothing.
  const cards: Card[] = countsSides(props.kind)
    ? ["once", "each", "leftRight", "one"]
    : ["once", "leftRight", "one"];
  const detailOf = (card: Card) =>
    countsSides(props.kind) || card === "leftRight" ? DETAILS[card] : null;

  return (
    <View style={styles.group}>
      <Text role="small" accessibilityRole="header">
        How you do it
      </Text>
      <View
        style={styles.group}
        accessibilityRole="radiogroup"
        accessibilityLabel="How you do it"
      >
        {cards.map((card) => {
          const on = card === picked;
          const ink = on && styles.onPrimary;
          const detail = detailOf(card);
          return (
            <Pressable
              key={card}
              haptic="tick"
              onPress={() =>
                props.onChange(card !== "one" ? card : on ? value : "left")
              }
              accessibilityRole="radio"
              accessibilityState={{ checked: on }}
              accessibilityLabel={[NAMES[card], detail]
                .filter(Boolean)
                .join(". ")}
              style={[
                styles.card,
                large && styles.cardLarge,
                on && styles.cardOn,
              ]}
            >
              <Picture
                card={card}
                side={value === "right" ? "right" : "left"}
                color={(on ? styles.onPrimary : styles.ink).color as string}
              />
              <View style={large ? styles.wordsLarge : styles.words}>
                <Text style={[styles.strong, ink]}>{NAMES[card]}</Text>
                {detail && (
                  <Text role="small" style={ink}>
                    {detail}
                  </Text>
                )}
              </View>
            </Pressable>
          );
        })}
      </View>
      {picked === "one" && (
        <View
          style={styles.sides}
          accessibilityRole="radiogroup"
          accessibilityLabel="Which side"
        >
          {SIDES.map(([side, name]) => {
            const on = side === value;
            return (
              <Pressable
                key={side}
                haptic="tick"
                onPress={() => props.onChange(side)}
                accessibilityRole="radio"
                accessibilityState={{ checked: on }}
                accessibilityLabel={name}
                style={[styles.side, on && styles.cardOn]}
              >
                <Text style={[styles.strong, on && styles.onPrimary]}>
                  {name}
                </Text>
              </Pressable>
            );
          })}
        </View>
      )}
    </View>
  );
}

/** Someone with a barbell, with two dumbbells, in two halves, or with one half. */
function Picture(props: { card: Card; side: "left" | "right"; color: string }) {
  const { card, side, color } = props;
  const part = (left: number, top: number, width: number, height: number) => (
    <View
      style={{
        position: "absolute",
        left,
        top,
        width,
        height,
        borderRadius: 2,
        backgroundColor: color,
      }}
    />
  );
  const dumbbell = (left: number) => (
    <>
      {part(left, 23, 3, 12)}
      {part(left + 3, 27, 6, 4)}
      {part(left + 9, 23, 3, 12)}
    </>
  );
  return (
    <View
      style={{ width: 72, height: 44, alignItems: "center" }}
      accessible={false}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      <Body
        sides={card === "leftRight" || card === "one" ? 2 : 1}
        size={44}
        color={color}
        only={card === "one" ? side : undefined}
      />
      {card === "once" && (
        <>
          {part(0, 27, 72, 4)}
          {part(3, 19, 4, 20)}
          {part(65, 19, 4, 20)}
        </>
      )}
      {card === "each" && (
        <>
          {dumbbell(1)}
          {dumbbell(59)}
        </>
      )}
    </View>
  );
}

const useStyles = themedStyles((c, dark) => ({
  group: { gap: 8 },
  card: {
    flexDirection: "row",
    alignItems: "center",
    gap: 16,
    minHeight: 72,
    paddingVertical: 12,
    paddingHorizontal: 16,
    borderRadius: 8,
    borderWidth: 1.5,
    borderColor: dark ? c.secondary : c.line,
    backgroundColor: dark ? c.secondary : undefined,
  },
  // Large text needs the whole width.
  cardLarge: { flexDirection: "column", alignItems: "flex-start", gap: 8 },
  cardOn: { backgroundColor: c.primary, borderColor: c.primary },
  words: { flex: 1, gap: 2 },
  wordsLarge: { gap: 2 },
  sides: { flexDirection: "row", gap: 8 },
  side: {
    flex: 1,
    minHeight: 48,
    alignItems: "center",
    justifyContent: "center",
    paddingVertical: 8,
    borderRadius: 8,
    borderWidth: 1.5,
    borderColor: dark ? c.secondary : c.line,
    backgroundColor: dark ? c.secondary : undefined,
  },
  strong: { fontWeight: "600" },
  ink: { color: c.text },
  onPrimary: { color: c.onPrimary },
}));
