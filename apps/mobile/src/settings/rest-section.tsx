import { useRouter } from "expo-router";
import { useEffect, useRef, useState } from "react";
import { AppState, Platform, View } from "react-native";
import { Icon } from "@/ui/icon";
import { Pressable } from "@/ui/pressable";
import { exactAlarmsOff, openExactAlarmSettings } from "@/ui/rest-notification";
import { Segmented } from "@/ui/segmented";
import { Text, themedStyles } from "@/ui/theme";
import { useActiveWorkout } from "@/workout/active-workout";
import { RestDial } from "@/workout/rest-dial";
import type { RestSettings } from "@/workout/rest-settings";
import { RestSheet } from "@/workout/rest-sheet";
import { Row, SwitchRow } from "./components";
import { alertOf, alertSettings, REST_ALERTS } from "./logic";
import { Card, Field, Problem, Rows } from "./page";

/** Only Android's notification can alert. */
const alerts = () => Platform.OS === "android";

/** The rest after each set, how long it is and how it ends, with the rest of it one page down. */
export function RestSection() {
  const styles = useStyles();
  const { restDirection, restSettings, setRestSettings } = useActiveWorkout();
  const router = useRouter();
  const [typing, setTyping] = useState(false);
  const { on, defaultSeconds } = restSettings;
  const now = useRef(defaultSeconds);
  now.current = defaultSeconds;
  const change = (seconds: number) => {
    now.current = seconds;
    setRestSettings({ defaultSeconds: seconds });
  };
  const more = extras(restSettings, restDirection);
  return (
    <Card>
      <SwitchRow
        title="Rest"
        accessibilityLabel="Start a rest after each set"
        value={on}
        onValueChange={(value) => setRestSettings({ on: value })}
        style={styles.head}
      >
        <View style={styles.grow}>
          <Text role="title">Rest</Text>
          {!on && <Text role="small">Doesn't start after a set</Text>}
        </View>
      </SwitchRow>
      {on && (
        <>
          <RestDial
            min={15}
            seconds={defaultSeconds}
            now={now}
            onChange={change}
            onType={() => setTyping(true)}
          />
          {alerts() && <AlertChoice />}
          <Pressable
            feedback="dim"
            onPress={() => router.push("/settings/rest")}
            accessibilityRole="button"
            accessibilityLabel={`More about rest. ${more}`}
            style={styles.more}
          >
            <Text role="small" style={styles.grow}>
              {more}
            </Text>
            <Icon name="chevron_right" color="muted" />
          </Pressable>
        </>
      )}
      {typing && (
        <RestSheet
          title="Default rest"
          seconds={defaultSeconds}
          onDone={(seconds) => {
            setTyping(false);
            setRestSettings({ defaultSeconds: seconds });
          }}
          onClose={() => setTyping(false)}
        />
      )}
    </Card>
  );
}

/** What the next page has set, in one line. */
function extras(s: RestSettings, direction: "up" | "down"): string {
  return [
    direction === "down" ? "Counts down" : "Counts up",
    alerts() &&
      alertOf(s) !== "silent" &&
      s.keepRinging &&
      `${s.sound ? "rings" : "buzzes"} until you stop it`,
    s.keepScreenOn && "screen on",
  ]
    .filter(Boolean)
    .join(", ");
}

function AlertChoice() {
  const { restSettings, setRestSettings } = useActiveWorkout();
  const alert = alertOf(restSettings);
  const [late, setLate] = useState(exactAlarmsOff);
  // Android 12 and 12L only, while the user has exact alarms off for lite.
  useEffect(() => {
    const sub = AppState.addEventListener("change", (state) => {
      if (state === "active") setLate(exactAlarmsOff());
    });
    return () => sub.remove();
  }, []);
  return (
    <>
      <Segmented
        label="When the rest ends"
        value={alert}
        onChange={(next) => setRestSettings(alertSettings(next))}
        options={REST_ALERTS}
      />
      {late && alert !== "silent" && (
        <Problem
          text="Alerts can be late"
          action="Allow"
          spoken="Allow exact alarms"
          onPress={openExactAlarmSettings}
        />
      )}
    </>
  );
}

/** What fewer people change. Buzz and Alert me only show once there's an alert for them. */
export function RestExtras() {
  const { restDirection, setRestDirection, restSettings, setRestSettings } =
    useActiveWorkout();
  const router = useRouter();
  const { vibration, longVibration, keepRinging, keepScreenOn } = restSettings;
  const remembered = Object.keys(restSettings.exercises).length;
  return (
    <Card>
      {alerts() && vibration && (
        <Field name="Buzz">
          <Segmented
            label="Buzz"
            value={longVibration ? "long" : "short"}
            onChange={(v) => setRestSettings({ longVibration: v === "long" })}
            options={[
              { value: "short", label: "Short" },
              { value: "long", label: "Long" },
            ]}
          />
        </Field>
      )}
      {alerts() && alertOf(restSettings) !== "silent" && (
        <Field name="Alert me">
          <Segmented
            label="Alert me"
            value={keepRinging ? "on" : "once"}
            onChange={(v) => setRestSettings({ keepRinging: v === "on" })}
            options={[
              { value: "once", label: "Once" },
              { value: "on", label: "Until I stop it" },
            ]}
          />
        </Field>
      )}
      <Field name="Clock">
        <Segmented
          label="Clock"
          value={restDirection}
          onChange={setRestDirection}
          options={[
            { value: "down", label: "Counts down" },
            { value: "up", label: "Counts up" },
          ]}
        />
      </Field>
      <Rows>
        <SwitchRow
          title="Keep screen on"
          accessibilityLabel="Keep screen on while you rest"
          value={keepScreenOn}
          onValueChange={(on) => setRestSettings({ keepScreenOn: on })}
        />
        {remembered > 0 && (
          <Row
            title="Rest by exercise"
            subtitle={`${remembered} with their own`}
            chevron
            onPress={() => router.push("/settings/rests")}
          />
        )}
      </Rows>
    </Card>
  );
}

const useStyles = themedStyles(() => ({
  head: {
    minHeight: 48,
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
  },
  grow: { flex: 1, minWidth: 0 },
  more: {
    minHeight: 48,
    marginBottom: -8,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
}));
