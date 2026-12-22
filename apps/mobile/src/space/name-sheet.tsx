import { MAX_TITLE_LENGTH } from "@lite/core";
import { useEffect, useState } from "react";
import { KeyboardAvoidingView, Modal, Pressable, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Text, themedStyles } from "@/ui/theme";
import { Field } from "./field";
import { Key } from "./key";

/** One name to type. */
export function NameSheet({
  open,
  title,
  initial,
  error,
  busy,
  onSubmit,
  onClose,
}: {
  open: boolean;
  title: string;
  initial: string;
  error: string | null;
  busy: boolean;
  onSubmit: (name: string) => void;
  onClose: () => void;
}) {
  const styles = useStyles();
  const { bottom } = useSafeAreaInsets();
  const [name, setName] = useState(initial);
  // The error is about this name, so it goes once the name changes.
  const [refused, setRefused] = useState<string | null>(null);
  const submit = () => {
    setRefused(name);
    onSubmit(name);
  };
  useEffect(() => {
    if (open) setName(initial);
  }, [open, initial]);
  if (!open) return null;
  return (
    <Modal
      visible
      transparent
      animationType="fade"
      onRequestClose={onClose}
      statusBarTranslucent
      navigationBarTranslucent
    >
      <KeyboardAvoidingView behavior="padding" style={styles.root}>
        <Pressable
          style={styles.air}
          onPress={onClose}
          accessibilityRole="button"
          accessibilityLabel="Close"
        />
        <View style={[styles.sheet, { paddingBottom: 18 + bottom }]}>
          <Text style={styles.title} accessibilityRole="header">
            {title}
          </Text>
          <View style={styles.row}>
            <View style={styles.flex}>
              <Field
                label={title}
                value={name}
                onChangeText={setName}
                autoFocus
                maxLength={MAX_TITLE_LENGTH}
                returnKeyType="done"
                onSubmitEditing={submit}
                error={name === refused ? error : null}
              />
            </View>
            <Key
              glyph="check"
              tone="ink"
              busy={busy}
              onPress={submit}
              a11y="Save"
            />
          </View>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const useStyles = themedStyles((c) => ({
  root: { flex: 1, justifyContent: "flex-end" },
  flex: { flex: 1 },
  air: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: "rgba(10,20,26,0.55)",
  },
  sheet: {
    backgroundColor: c.background,
    padding: 16,
    paddingTop: 20,
    gap: 10,
  },
  title: { fontSize: 26, fontWeight: "800" },
  row: { flexDirection: "row", gap: 12, alignItems: "flex-start" },
}));
