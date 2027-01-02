import {
  type ComponentProps,
  type ComponentRef,
  useRef,
  useState,
} from "react";
import { TextInput } from "react-native";
import { fonts, Text, themedStyles, useColors } from "@/ui/theme";
import { useBlurOnHide } from "@/ui/use-blur-on-hide";

/** A filled multi-line input for notes. */
export function NotesField({
  invalid = false,
  compact = false,
  ...props
}: Omit<ComponentProps<typeof TextInput>, "style" | "placeholderTextColor"> & {
  invalid?: boolean;
  /** One line tall until it has more, for an exercise's notes inside its card. */
  compact?: boolean;
}) {
  const styles = useStyles();
  const c = useColors();
  const input = useRef<ComponentRef<typeof TextInput>>(null);
  const [focused, setFocused] = useState(false);
  useBlurOnHide(input, focused);
  return (
    // It scrolls inside past its maxHeight, so the line in use stays above the keyboard.
    <TextInput
      multiline
      textAlignVertical="top"
      {...props}
      ref={input}
      onFocus={(e) => {
        setFocused(true);
        props.onFocus?.(e);
      }}
      onBlur={(e) => {
        setFocused(false);
        props.onBlur?.(e);
      }}
      style={[
        styles.notes,
        compact && styles.notesCompact,
        invalid && styles.invalid,
      ]}
      placeholderTextColor={c.muted}
      selectionColor={c.selection}
      cursorColor={c.primary}
    />
  );
}

/** A red line under a field. Screen readers hear it when it appears. */
export function FieldError({ message }: { message: string }) {
  const styles = useStyles();
  return (
    <Text style={styles.errorText} accessibilityRole="alert">
      {message}
    </Text>
  );
}

const useStyles = themedStyles((c) => ({
  notes: {
    minHeight: 72,
    maxHeight: 160,
    borderRadius: 8,
    paddingHorizontal: 16,
    paddingTop: 12,
    paddingBottom: 12,
    fontFamily: fonts.regular,
    fontSize: 16,
    color: c.text,
    backgroundColor: c.surface,
  },
  notesCompact: {
    minHeight: 48,
    backgroundColor: c.background,
  },
  invalid: { borderWidth: 1.5, borderColor: c.error },
  errorText: { fontSize: 13, fontWeight: "600", color: c.error },
}));
