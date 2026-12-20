import type { ComponentProps, Ref } from "react";
import { Pressable, TextInput, View } from "react-native";
import { Text, themedStyles, useColors } from "./theme";

type TextFieldProps = Omit<
  ComponentProps<typeof TextInput>,
  "style" | "placeholderTextColor"
> & {
  ref?: Ref<TextInput>;
  /** Shows a clear button while the field has text. */
  onClear?: () => void;
};

/** A filled single-line text input in the theme's surface colour. */
export function TextField({ onClear, ref, ...props }: TextFieldProps) {
  const styles = useStyles();
  const c = useColors();
  const showClear = onClear !== undefined && (props.value ?? "").length > 0;
  return (
    <View style={styles.box}>
      <TextInput
        ref={ref}
        {...props}
        style={styles.input}
        placeholderTextColor={c.muted}
        selectionColor={c.primary}
        cursorColor={c.primary}
      />
      {showClear && (
        <Pressable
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

const useStyles = themedStyles((c) => ({
  box: {
    flexDirection: "row",
    alignItems: "center",
    minHeight: 48,
    borderRadius: 24,
    paddingLeft: 18,
    paddingRight: 6,
    backgroundColor: c.surface,
  },
  input: { flex: 1, fontSize: 16, paddingVertical: 10, color: c.text },
  clear: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: "center",
    justifyContent: "center",
  },
  clearText: { fontSize: 16, color: c.muted },
}));
