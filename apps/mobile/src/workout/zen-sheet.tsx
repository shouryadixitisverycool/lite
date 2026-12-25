import type { Uuid } from "@lite/core";
import { useState } from "react";
import { Modal, Pressable, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Toggle } from "@/settings/components";
import { Button } from "@/ui/button";
import {
  openQuietSettings,
  quietAllowed,
  quietSupported,
} from "@/ui/rest-notification";
import { Text, themedStyles } from "@/ui/theme";
import { setZen, useZen } from "./zen-store";

/**
 * Opens on the first tap on Zen, before Zen does, and once more for who saw it without "Quiet other
 * apps". A workout that opens in Zen has it on top. Closing it without Start changes no setting.
 */
export function ZenSheet(props: { workoutId: Uuid; onClose(): void }) {
  const styles = useStyles();
  const insets = useSafeAreaInsets();
  const zen = useZen();
  const [keepScreenOn, setKeepScreenOn] = useState(zen.keepScreenOn);
  const [quiet, setQuiet] = useState(zen.quiet);
  const asksAndroid = quiet && quietSupported() && !quietAllowed();
  const [every, setEvery] = useState(zen.every);
  const start = () => {
    setZen({
      quiet,
      keepScreenOn,
      every,
      started: true,
      quietSeen: quietSupported(),
      picked: { workoutId: props.workoutId, on: true },
    });
    props.onClose();
    // Over Zen, which is there on the way back. This sheet doesn't come back after Start, so it asks once.
    if (asksAndroid) openQuietSettings();
  };
  return (
    <Modal
      visible
      transparent
      animationType="slide"
      onRequestClose={props.onClose}
      statusBarTranslucent
    >
      <View style={styles.root}>
        <Pressable
          style={styles.scrim}
          onPress={props.onClose}
          accessibilityRole="button"
          accessibilityLabel="Close"
        />
        <View style={[styles.sheet, { paddingBottom: insets.bottom + 24 }]}>
          <Text role="title" accessibilityRole="header">
            Zen mode
          </Text>
          <Text style={styles.about}>
            One set at a time. Friends, records and menus wait until you finish.
          </Text>
          {quietSupported() && (
            <View style={styles.row}>
              <View style={styles.grow}>
                <Text style={styles.strong}>Quiet other apps</Text>
                <Text role="small">
                  Do Not Disturb until you finish. Calls and alarms still ring.
                  {asksAndroid &&
                    " Android has to allow it: pick Lite in the list that opens."}
                </Text>
              </View>
              <Toggle
                value={quiet}
                onValueChange={setQuiet}
                accessibilityLabel="Quiet other apps"
              />
            </View>
          )}
          <View style={styles.row}>
            <Text style={[styles.grow, styles.strong]}>Keep screen on</Text>
            <Toggle
              value={keepScreenOn}
              onValueChange={setKeepScreenOn}
              accessibilityLabel="Keep screen on"
            />
          </View>
          <View style={styles.row}>
            <View style={styles.grow}>
              <Text style={styles.strong}>Every workout</Text>
              <Text role="small">Open workouts like this.</Text>
            </View>
            <Toggle
              value={every}
              onValueChange={setEvery}
              accessibilityLabel="Every workout"
            />
          </View>
          <View style={styles.start}>
            <Button label="Start Zen" kind="primary" onPress={start} />
          </View>
        </View>
      </View>
    </Modal>
  );
}

const useStyles = themedStyles((c) => ({
  root: { flex: 1, justifyContent: "flex-end" },
  scrim: { ...StyleSheet.absoluteFill, backgroundColor: "rgba(0,0,0,0.45)" },
  sheet: {
    backgroundColor: c.surface,
    borderTopLeftRadius: 16,
    borderTopRightRadius: 16,
    paddingHorizontal: 16,
    paddingTop: 24,
  },
  about: { color: c.muted, marginTop: 8, marginBottom: 16 },
  row: {
    minHeight: 60,
    flexDirection: "row",
    alignItems: "center",
    gap: 16,
    paddingVertical: 8,
    borderTopWidth: 1,
    borderColor: c.line,
  },
  grow: { flex: 1 },
  strong: { fontWeight: "600" },
  start: { marginTop: 16 },
}));
