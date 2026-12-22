import { useEffect, useSyncExternalStore } from "react";
import { Modal, Pressable, View } from "react-native";
import Animated, { FadeInDown, ReduceMotion } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { alertStore } from "@/ui/alert";
import { Haptic } from "@/ui/haptic";
import { Text, themedStyles } from "@/ui/theme";
import { Key } from "./key";

/** Draws the dialogs `Alert.alert` asks for, one at a time, under the thumb. */
export function AskHost() {
  const styles = useStyles();
  const { bottom } = useSafeAreaInsets();
  const ask = useSyncExternalStore(
    alertStore.subscribe,
    alertStore.current,
    alertStore.current,
  );
  const id = ask?.id;
  useEffect(() => {
    if (id !== undefined) Haptic.wall();
  }, [id]);
  if (!ask) return null;
  const cancel = ask.buttons.find((b) => b.style === "cancel");
  const dismiss = () => alertStore.close(ask.id, cancel);
  return (
    <Modal
      visible
      transparent
      animationType="fade"
      onRequestClose={dismiss}
      statusBarTranslucent
      navigationBarTranslucent
    >
      <View style={styles.root}>
        <Pressable
          style={styles.air}
          onPress={dismiss}
          accessibilityRole="button"
          accessibilityLabel="Close"
        />
        <Animated.View
          key={ask.id}
          entering={FadeInDown.duration(180).reduceMotion(ReduceMotion.System)}
          style={[styles.card, { paddingBottom: 20 + bottom }]}
          accessibilityRole="alert"
          accessibilityViewIsModal
        >
          <Text style={styles.title} accessibilityRole="header">
            {ask.title}
          </Text>
          {ask.message ? (
            <Text style={styles.message}>{ask.message}</Text>
          ) : null}
          <View style={styles.row}>
            {ask.buttons.map((b) => (
              <Key
                key={b.text}
                wide
                label={b.text}
                tone={
                  b.style === "cancel"
                    ? "plain"
                    : b.style === "destructive"
                      ? "danger"
                      : "ink"
                }
                onPress={() => alertStore.close(ask.id, b)}
              />
            ))}
          </View>
        </Animated.View>
      </View>
    </Modal>
  );
}

const useStyles = themedStyles((c) => ({
  root: { flex: 1, justifyContent: "flex-end" },
  air: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: "rgba(10,20,26,0.55)",
  },
  card: { backgroundColor: c.background, padding: 20, paddingTop: 24, gap: 8 },
  title: { fontSize: 28, fontWeight: "800" },
  message: { fontSize: 18, color: c.muted, lineHeight: 23 },
  row: { flexDirection: "row", gap: 12, marginTop: 12 },
}));
