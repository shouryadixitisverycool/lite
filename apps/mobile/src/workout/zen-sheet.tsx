import type { Uuid } from "@lite/core";
import { useState } from "react";
import { ScrollView, View } from "react-native";
import { SwitchRow } from "@/settings/components";
import { BottomSheet } from "@/ui/bottom-sheet";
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
    <BottomSheet style={styles.sheet} onClose={props.onClose}>
      <ScrollView
        style={styles.scroll}
        bounces={false}
        keyboardShouldPersistTaps="handled"
      >
        <Text role="title" accessibilityRole="header">
          Zen mode
        </Text>
        <Text style={styles.about}>
          One set at a time. Friends, records and menus wait until you finish.
        </Text>
        {quietSupported() && (
          <SheetSwitch
            title="Quiet other apps"
            subtitle={`Do Not Disturb until you finish. Calls and alarms still ring.${
              asksAndroid
                ? " Android has to allow it: pick Lite in the list that opens."
                : ""
            }`}
            value={quiet}
            onValueChange={setQuiet}
          />
        )}
        <SheetSwitch
          title="Keep screen on"
          value={keepScreenOn}
          onValueChange={setKeepScreenOn}
        />
        <SheetSwitch
          title="Every workout"
          subtitle="Open workouts like this."
          value={every}
          onValueChange={setEvery}
        />
        <View style={styles.start}>
          <Button label="Start Zen" kind="primary" onPress={start} />
        </View>
      </ScrollView>
    </BottomSheet>
  );
}

/** A switch row in the sheet's own type and spacing. */
function SheetSwitch(props: {
  title: string;
  subtitle?: string;
  value: boolean;
  onValueChange(value: boolean): void;
}) {
  const styles = useStyles();
  return (
    <SwitchRow {...props} style={styles.row}>
      <View style={styles.grow}>
        <Text style={styles.strong}>{props.title}</Text>
        {props.subtitle ? <Text role="small">{props.subtitle}</Text> : null}
      </View>
    </SwitchRow>
  );
}

const useStyles = themedStyles((c) => ({
  // Large text makes it taller than the screen, so it scrolls.
  sheet: { maxHeight: "90%" },
  scroll: { flexGrow: 0 },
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
