import { type ComponentProps, type Ref, useState } from "react";
import { TextInput, View } from "react-native";
import { Pressable } from "./pressable";
import { fonts, Text, themedStyles, useColors } from "./theme";

type TextFieldProps = Omit<
  ComponentProps<typeof TextInput>,
  "style" | "placeholderTextColor"
> & {
  ref?: Ref<TextInput>;
  /** Shows a clear button while the field has text. */
  onClear?: () => void;
};

/** A 56 tall single-line text input. Outlined on `surface` in light, filled in dark, with a 2 px `ink` border on focus. */
export function TextField({ onClear, ref, ...props }: TextFieldProps) {
  const styles = useStyles();
  const c = useColors();
  const [focused, setFocused] = useState(false);
  const showClear = onClear !== undefined && (props.value ?? "").length > 0;
  return (
    <View style={[styles.box, focused && styles.focused]}>
      <TextInput
        ref={ref}
        {...props}
        onFocus={(e) => {
          setFocused(true);
          props.onFocus?.(e);
        }}
        onBlur={(e) => {
          setFocused(false);
          props.onBlur?.(e);
        }}
        style={styles.input}
        placeholderTextColor={c.muted}
        selectionColor={c.selection}
        cursorColor={c.primary}
      />
      {showClear && (
        <Pressable
          haptic="tap"
          onPress={onClear}
          hitSlop={8}
          accessibilityRole="button"
          accessibilityLabel="Clear"
          style={styles.clear}
        >
          <Text style={styles.clearText}>✕</Text>
        </Pressable>
      )}
    </View>
  );
}

const useStyles = themedStyles((c, dark) => ({
  box: {
    flexDirection: "row",
    alignItems: "center",
    minHeight: 56,
    borderRadius: 8,
    paddingLeft: 16,
    paddingRight: 6,
    borderWidth: 1.5,
    borderColor: dark ? c.secondary : c.line,
    backgroundColor: dark ? c.secondary : c.surface,
  },
  focused: { borderWidth: 2, borderColor: c.text },
  input: {
    flex: 1,
    fontFamily: fonts.regular,
    fontSize: 16,
    paddingVertical: 10,
    color: c.text,
  },
  clear: {
    width: 36,
    height: 36,
    borderRadius: 8,
    alignItems: "center",
    justifyContent: "center",
  },
  clearText: { fontSize: 16, color: c.muted },
}));
