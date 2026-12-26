import { useEffect, useState } from "react";
import { AppState } from "react-native";
import { Button } from "@/ui/button";
import {
  openQuietSettings,
  quietAllowed,
  quietSupported,
} from "@/ui/rest-notification";
import { setZen, useZen } from "@/workout/zen-store";
import { Divider, Row, Section, Toggle } from "./components";

/** The switches from Zen's first sheet, to change them later. */
export function ZenSection() {
  const { keepScreenOn, every } = useZen();
  return (
    <Section title="Zen mode" footer="Kept on this phone only.">
      {quietSupported() && <QuietRows />}
      <Row
        title="Keep screen on"
        right={
          <Toggle
            value={keepScreenOn}
            onValueChange={(on) => setZen({ keepScreenOn: on })}
            accessibilityLabel="Keep screen on in Zen"
          />
        }
      />
      <Divider />
      <Row
        title="Every workout"
        subtitle="Open workouts in Zen."
        right={
          <Toggle
            value={every}
            onValueChange={(on) => setZen({ every: on })}
            accessibilityLabel="Every workout in Zen"
          />
        }
      />
    </Section>
  );
}

/** The switch, and a way to allow it while Android doesn't. */
function QuietRows() {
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
      <Row
        title="Quiet other apps"
        subtitle="Do Not Disturb until you finish. Calls and alarms still ring."
        right={
          <Toggle
            value={quiet}
            onValueChange={(on) => setZen({ quiet: on })}
            accessibilityLabel="Quiet other apps in Zen"
          />
        }
      />
      <Divider />
      {quiet && !allowed && (
        <>
          <Row
            title="Android has to allow it"
            subtitle="Pick Lite in the list. Zen works without it."
            right={
              <Button
                label="Allow"
                accessibilityLabel="Allow Do Not Disturb"
                onPress={openQuietSettings}
              />
            }
          />
          <Divider />
        </>
      )}
    </>
  );
}
