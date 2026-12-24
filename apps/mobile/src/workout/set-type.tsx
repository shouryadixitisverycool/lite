import { View } from "react-native";
import {
  type KnownSetType,
  SET_TYPE_HINTS,
  SET_TYPE_LABELS,
  SET_TYPES,
} from "@/history/logic";
import { Icon } from "@/ui/icon";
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
}: {
  label: string;
  type: string;
  caret?: boolean;
  boxed?: boolean;
}) {
  const styles = useStyles();
  const strong = caret || type !== "normal";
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

/** The set types for a sheet, each with its mark. `number` is what a normal set here is called. */
export const typeActions = (
  number: string,
  onPick: (type: KnownSetType) => void,
  current?: string,
) =>
  SET_TYPES.map((type) => ({
    label: SET_TYPE_LABELS[type],
    hint: SET_TYPE_HINTS[type],
    mark: (
      <SetMark
        type={type}
        label={type === "normal" ? number : (setLabels([type])[0] ?? "")}
      />
    ),
    ...(current === undefined
      ? { haptic: "none" as const }
      : { selected: type === current }),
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
