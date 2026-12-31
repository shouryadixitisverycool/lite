import { useEffect, useState } from "react";
import { AppState, View } from "react-native";
import {
  openQuietSettings,
  quietAllowed,
  quietSupported,
} from "@/ui/rest-notification";
import { themedStyles } from "@/ui/theme";
import { setZen, useZen } from "@/workout/zen-store";
import { SwitchRow } from "./components";
import { Card, Problem } from "./page";

/** The switches from Zen's first sheet, to change them later. */
export function ZenSection() {
  const { keepScreenOn, every } = useZen();
  return (
    <Card tight>
      <SwitchRow
        title="Open every workout in Zen"
        value={every}
        onValueChange={(on) => setZen({ every: on })}
      />
      {quietSupported() && <QuietRows />}
      <SwitchRow
        title="Keep screen on"
        value={keepScreenOn}
        onValueChange={(on) => setZen({ keepScreenOn: on })}
        accessibilityLabel="Keep screen on in Zen"
      />
    </Card>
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
        subtitle="Calls and alarms still ring"
        value={quiet}
        onValueChange={(on) => setZen({ quiet: on })}
        accessibilityLabel="Quiet other apps in Zen"
      />
      {quiet && !allowed && (
        <View style={styles.problem}>
          <Problem
            text="Android has to allow Do Not Disturb. Pick Lite in the list."
            action="Allow"
            spoken="Allow Do Not Disturb"
            onPress={openQuietSettings}
          />
        </View>
      )}
    </>
  );
}

const useStyles = themedStyles(() => ({
  problem: { paddingHorizontal: 16, paddingVertical: 4 },
}));
