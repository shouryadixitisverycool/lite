import { useRouter } from "expo-router";
import { type ReactNode, useEffect, useState } from "react";
import { AppState, Platform, View } from "react-native";
import { Button } from "@/ui/button";
import { Chip } from "@/ui/chip";
import { exactAlarmsOff, openExactAlarmSettings } from "@/ui/rest-notification";
import { Text, themedStyles } from "@/ui/theme";
import { useActiveWorkout } from "@/workout/active-workout";
import type { RestSettings } from "@/workout/rest-settings";
import { RestSheet } from "@/workout/rest-sheet";
import { spokenTime, timeLabel } from "@/workout/stopwatch";
import { Block, Divider, Row, Section, Toggle } from "./components";

/** How the rest timer counts and alerts. Kept on this phone, and a running rest follows at once. */
export function RestSection() {
  const styles = useStyles();
  const { restDirection, setRestDirection, restSettings, setRestSettings } =
    useActiveWorkout();
  const router = useRouter();
  const [picking, setPicking] = useState(false);
  const remembered = Object.keys(restSettings.exercises).length;
  const { on, defaultSeconds, sound, vibration } = restSettings;

  const toggle = (
    title: string,
    key: Exclude<keyof RestSettings, "defaultSeconds" | "exercises">,
  ): ReactNode => (
    <Row
      title={title}
      right={
        <Toggle
          value={restSettings[key]}
          onValueChange={(value) => setRestSettings({ [key]: value })}
          accessibilityLabel={title}
        />
      }
    />
  );

  return (
    <Section title="Rest timer" footer="Kept on this phone only.">
      {toggle("Start after each set", "on")}
      {on && (
        <>
          <Divider />
          <Row
            title="Default rest"
            accessibilityLabel={`Default rest, ${spokenTime(defaultSeconds)}`}
            right={
              <Text style={styles.value}>{timeLabel(defaultSeconds)}</Text>
            }
            chevron
            onPress={() => setPicking(true)}
          />
          {remembered > 0 && (
            <>
              <Divider />
              <Row
                title="Rest by exercise"
                accessibilityLabel={`Rest by exercise, ${remembered}`}
                right={<Text style={styles.value}>{remembered}</Text>}
                chevron
                onPress={() => router.push("/settings/rests")}
              />
            </>
          )}
          <Divider />
          <Block>
            <View
              style={styles.chips}
              accessibilityLabel="Rest timer direction"
            >
              <Chip
                label="Counts down"
                selected={restDirection === "down"}
                onPress={() => setRestDirection("down")}
              />
              <Chip
                label="Counts up"
                selected={restDirection === "up"}
                onPress={() => setRestDirection("up")}
              />
            </View>
          </Block>
          {Platform.OS === "android" && (
            <>
              <Divider />
              {toggle("Sound", "sound")}
              <Divider />
              {toggle("Vibration", "vibration")}
              {vibration && (
                <>
                  <Divider />
                  {toggle("Long vibration", "longVibration")}
                </>
              )}
              {(sound || vibration) && (
                <>
                  <Divider />
                  {toggle("Keep ringing", "keepRinging")}
                </>
              )}
            </>
          )}
          <Divider />
          {toggle("Keep screen on", "keepScreenOn")}
          <ExactAlarmRow />
        </>
      )}
      {picking && (
        <RestSheet
          title="Default rest"
          seconds={defaultSeconds}
          onDone={(seconds) => {
            setPicking(false);
            setRestSettings({ defaultSeconds: seconds });
          }}
          onClose={() => setPicking(false)}
        />
      )}
    </Section>
  );
}

/** Android 12 and 12L only, while the user has exact alarms off for lite. */
function ExactAlarmRow() {
  const [off, setOff] = useState(exactAlarmsOff);
  useEffect(() => {
    const sub = AppState.addEventListener("change", (state) => {
      if (state === "active") setOff(exactAlarmsOff());
    });
    return () => sub.remove();
  }, []);
  if (!off) return null;
  return (
    <>
      <Divider />
      <Row
        title="Alerts can be late"
        right={
          <Button
            label="Allow"
            accessibilityLabel="Allow exact alarms"
            onPress={openExactAlarmSettings}
          />
        }
      />
    </>
  );
}

const useStyles = themedStyles((c) => ({
  value: { fontSize: 16, color: c.muted, fontVariant: ["tabular-nums"] },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
}));
