import { useEffect, useState } from "react";
import { AppState, View } from "react-native";
import { Button } from "@/ui/button";
import {
  openQuietSettings,
  quietAllowed,
  quietSupported,
} from "@/ui/rest-notification";
import { Text, themedStyles } from "@/ui/theme";
import { setZen, useZen } from "@/workout/zen-store";
import { Block, Divider, Section, SwitchRow } from "./components";

/** The switches from Zen's first sheet, to change them later. */
export function ZenSection() {
  const { keepScreenOn, every } = useZen();
  return (
    <Section title="Zen mode" footer="Kept on this phone only.">
      {quietSupported() && <QuietRows />}
      <SwitchRow
        title="Keep screen on"
        value={keepScreenOn}
        onValueChange={(on) => setZen({ keepScreenOn: on })}
        accessibilityLabel="Keep screen on in Zen"
      />
      <Divider />
      <SwitchRow
        title="Every workout"
        subtitle="Open workouts in Zen."
        value={every}
        onValueChange={(on) => setZen({ every: on })}
        accessibilityLabel="Every workout in Zen"
      />
    </Section>
  );
}

/** The switch, and a way to allow it while Android doesn't. */
function QuietRows() {
  const styles = useStyles();
  const { quiet } = useZen();
  const [allowed, setAllowed] = useState(quietAllowed);
  useEffect(() => {
    const sub = AppState.addEventListener("change", (state) => {
      if (state === "active") setAllowed(quietAllowed());
    });
    return () => sub.remove();
  }, []);
  return (
    <>
      <SwitchRow
        title="Quiet other apps"
        subtitle="Do Not Disturb until you finish. Calls and alarms still ring."
        value={quiet}
        onValueChange={(on) => setZen({ quiet: on })}
        accessibilityLabel="Quiet other apps in Zen"
      />
      <Divider />
      {quiet && !allowed && (
        <>
          <Block>
            <View style={styles.text}>
              <Text style={styles.title}>
                Android has to allow Do Not Disturb
              </Text>
              <Text style={styles.muted}>
                Pick Lite in the list. Zen works without it.
              </Text>
            </View>
            <View style={styles.actions}>
              <Button
                label="Allow"
                accessibilityLabel="Allow Do Not Disturb"
                onPress={openQuietSettings}
              />
            </View>
          </Block>
          <Divider />
        </>
      )}
    </>
  );
}

const useStyles = themedStyles((c) => ({
  text: { gap: 2 },
  title: { fontSize: 16, fontWeight: "500" },
  muted: { fontSize: 13, color: c.muted },
  actions: { flexDirection: "row" },
}));
