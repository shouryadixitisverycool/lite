import {
  hasTwoSides,
  oppositeSide,
  type SideChoice,
  type SideName,
} from "@lite/core";
import { View } from "react-native";
import { Icon } from "@/ui/icon";
import { Pressable } from "@/ui/pressable";
import { Text, themedStyles } from "@/ui/theme";
import { type Checkable, isLogged, onSide } from "./parts";

const NAMES: Record<SideName, string> = { left: "Left", right: "Right" };
const LETTERS: Record<SideName, string> = { left: "L", right: "R" };
/** It sits beside the deck's numbers, which matter more. */
const MAX_SCALE = 1.3;

/**
 * Which side of a split set the deck has (docs/UI.md, "Split sets"). An even set
 * has one button that splits it. A split one has a button per side with the one
 * in the deck lit, and a link that joins them while nothing is logged. The small
 * deck has room for one letter, which goes to the other side.
 */
export function SideSwitch(props: {
  set: Checkable;
  /** The side in the deck. Null for an even set. */
  side: SideName | null;
  small: boolean;
  /** The deck offers to split this even set. */
  splits: boolean;
  onPick(side: SideName): void;
  onChoose(choice: SideChoice): void;
}) {
  const styles = useStyles();
  const { set, side } = props;
  const letter = (s: SideName, on: boolean) => (
    <Text
      maxFontSizeMultiplier={MAX_SCALE}
      style={[styles.letter, on && styles.letterOn]}
    >
      {LETTERS[s]}
    </Text>
  );
  const spoken = (s: SideName) =>
    `${NAMES[s]} side${onSide(set, s).completedAt === null ? "" : ", logged"}`;

  if (side === null)
    return props.splits && !props.small ? (
      <Pressable
        onPress={() => props.onChoose("both")}
        hitSlop={SLOP}
        accessibilityRole="button"
        accessibilityLabel="Split left and right"
        accessibilityHint="This set and the ones after it"
        style={[styles.box, styles.split]}
      >
        {letter("left", false)}
        <View style={styles.line} />
        {letter("right", false)}
      </Pressable>
    ) : null;

  // A set with one side has nothing to switch to. Its sheet brings the other one back.
  if (!hasTwoSides({ side: set.side ?? null }))
    return (
      <View
        accessible
        accessibilityLabel={`${NAMES[side]} side only`}
        style={[styles.box, styles.on, props.small && styles.smallBox]}
      >
        {letter(side, true)}
      </View>
    );

  const other = oppositeSide(side);
  if (props.small)
    return (
      <Pressable
        onPress={() => props.onPick(other)}
        accessibilityRole="button"
        accessibilityLabel={spoken(side)}
        accessibilityHint={`Shows the ${other} side`}
        style={[styles.box, styles.on, styles.smallBox]}
      >
        {letter(side, true)}
      </Pressable>
    );

  return (
    <View style={styles.row}>
      <View style={styles.row} accessibilityRole="radiogroup">
        {(["left", "right"] as const).map((s) => (
          <Pressable
            key={s}
            onPress={s === side ? undefined : () => props.onPick(s)}
            hitSlop={SLOP}
            accessibilityRole="radio"
            accessibilityState={{ checked: s === side }}
            accessibilityLabel={spoken(s)}
            style={[styles.box, s === side && styles.on]}
          >
            {letter(s, s === side)}
          </Pressable>
        ))}
      </View>
      {!isLogged(set) && (
        <Pressable
          onPress={() => props.onChoose("even")}
          hitSlop={SLOP}
          accessibilityRole="button"
          accessibilityLabel="Join left and right"
          accessibilityHint="This set and the ones after it"
          style={styles.join}
        >
          <Icon name="link" size="small" color="muted" />
        </Pressable>
      )}
    </View>
  );
}

/** As tall as a finger with the 32 it shows. */
const SLOP = { top: 10, bottom: 6 };

const useStyles = themedStyles((c) => ({
  row: { flexDirection: "row", gap: 4 },
  box: {
    minWidth: 44,
    minHeight: 32,
    borderRadius: 8,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: c.secondary,
  },
  on: { backgroundColor: c.primary },
  smallBox: { minHeight: 48 },
  split: { flexDirection: "row", paddingHorizontal: 12, gap: 8 },
  line: { width: 1.5, height: 14, backgroundColor: c.muted },
  letter: { fontSize: 14, fontWeight: "600" },
  letterOn: { color: c.onPrimary },
  join: {
    minWidth: 44,
    minHeight: 32,
    alignItems: "center",
    justifyContent: "center",
  },
}));
