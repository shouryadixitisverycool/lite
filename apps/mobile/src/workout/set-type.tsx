import type { ReactNode } from "react";
import { View } from "react-native";
import {
  type KnownSetType,
  SET_TYPE_HINTS,
  SET_TYPE_LABELS,
  SET_TYPES,
} from "@/history/logic";
import { Icon } from "@/ui/icon";
import type { PressHaptic } from "@/ui/pressable";
import { Text, themedStyles } from "@/ui/theme";
import { setLabels } from "./logic";

/**
 * A set's number, W, F, or an arrow down for a drop. A caret says that it
 * opens the types. `boxed` draws the button too, for a row with none.
 */
export function SetMark({
  label,
  type,
  caret = false,
  boxed = false,
  strong = caret || type !== "normal",
}: {
  label: string;
  type: string;
  caret?: boolean;
  boxed?: boolean;
  /** In ink, and larger. */
  strong?: boolean;
}) {
  const styles = useStyles();
  return (
    <View style={[caret && styles.caret, boxed && styles.box]}>
      {type === "drop" ? (
        <Icon name="arrow_downward" size="small" />
      ) : (
        <Text role="small" style={strong && styles.strong}>
          {label}
        </Text>
      )}
      {caret && <Icon name="keyboard_arrow_down" size="caret" />}
    </View>
  );
}

/** One type in a set's menu. */
export interface SetTypeAction {
  label: string;
  /** What fits under its mark. */
  short: string;
  hint: string;
  mark: ReactNode;
  /** Left out when picking it adds a set. */
  selected?: boolean;
  haptic?: PressHaptic;
  onPress: () => void;
}

/**
 * The set types for a menu, each with its mark. `number` is what a normal set here is called.
 * `drops: false` leaves out Drop, for a set with none to go on. `warmups: false` leaves out
 * Warm-up, for a set with drops under it.
 */
export const typeActions = (
  number: string,
  onPick: (type: KnownSetType) => void,
  {
    current,
    drops = true,
    warmups = true,
  }: { current?: string; drops?: boolean; warmups?: boolean } = {},
): SetTypeAction[] =>
  SET_TYPES.filter(
    (type) =>
      type === current ||
      ((drops || type !== "drop") && (warmups || type !== "warmup")),
  ).map((type) => ({
    label: SET_TYPE_LABELS[type],
    short: type === "drop" ? "Drop" : SET_TYPE_LABELS[type],
    hint: SET_TYPE_HINTS[type],
    mark: (
      <SetMark
        strong
        type={type}
        label={type === "normal" ? number : (setLabels([type])[0] ?? "")}
      />
    ),
    ...(current === undefined
      ? { haptic: "none" as const }
      : { selected: type === current }),
    // Also for the current one. The last pick may still be saving, and this one takes it back.
    onPress: () => onPick(type),
  }));

const useStyles = themedStyles((c, dark) => ({
  caret: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
  },
  box: {
    minWidth: 40,
    minHeight: 36,
    paddingLeft: 4,
    borderRadius: 8,
    // Like other small controls: outlined in light mode, filled in dark.
    ...(dark
      ? { backgroundColor: c.secondary }
      : { borderWidth: 1.5, borderColor: c.line }),
  },
  strong: { fontSize: 16, fontWeight: "700", color: c.text },
}));
