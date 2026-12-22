import type { ReactNode } from "react";
import { TextInput, View } from "react-native";
import { Text, themedStyles, type, useColors } from "@/ui/theme";

/**
 * A text field: big type standing on a line. The label is what a screen
 * reader says and the placeholder, so it isn't written twice.
 */
export function Field({
  label,
  error,
  size = 26,
  right,
  ...input
}: {
  label: string;
  error?: string | null;
  size?: number;
  right?: ReactNode;
} & React.ComponentProps<typeof TextInput>) {
  const styles = useStyles();
  const c = useColors();
  return (
    <View>
      <View style={[styles.line, error ? styles.bad : null]}>
        <TextInput
          accessibilityLabel={label}
          placeholder={label}
          placeholderTextColor={c.muted}
          selectionColor={c.muted}
          cursorColor={c.text}
          autoCorrect={false}
          {...input}
          style={[
            styles.input,
            type(size, size > 30 ? "800" : "600"),
            input.style,
          ]}
        />
        {right}
      </View>
      {error ? (
        <Text style={styles.error} accessibilityRole="alert">
          {error}
        </Text>
      ) : null}
    </View>
  );
}

const useStyles = themedStyles((c) => ({
  line: {
    flexDirection: "row",
    alignItems: "center",
    borderBottomWidth: 3,
    borderBottomColor: c.text,
  },
  bad: { borderBottomColor: c.error },
  input: {
    flex: 1,
    minWidth: 0,
    minHeight: 54,
    color: c.text,
    paddingVertical: 6,
    paddingHorizontal: 0,
    // The line under it is the focus mark.
    outlineWidth: 0,
  },
  error: { color: c.error, fontSize: 18, fontWeight: "600", marginTop: 6 },
}));
