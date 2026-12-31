// The controls of each part of Settings. The versions differ in where they put them: a page, a sheet or a tab.
import { useRouter } from "expo-router";
import { type ReactNode, useState } from "react";
import { View } from "react-native";
import { Row, SwitchRow } from "@/settings/components";
import { changeAppearance, useAppearance } from "@/ui/appearance";
import { Button } from "@/ui/button";
import { Pressable } from "@/ui/pressable";
import { Segmented } from "@/ui/segmented";
import { TextField } from "@/ui/text-field";
import { Text, themedStyles } from "@/ui/theme";
import { ThemeOrb } from "@/ui/theme-orb";
import { paletteOf, type ThemeMode } from "@/ui/themes";
import { timeLabel } from "@/workout/stopwatch";
import { RestDial } from "../../menus/rest";
import {
  ALERTS,
  clearRefused,
  FRIEND_ALERTS,
  type FriendAlert,
  prefs,
  revoke,
  signOut,
  usePrefs,
} from "./prefs";

const { set } = prefs;
/** Leaves for one of the app's own pages. A sheet closes itself first. */
type Leave = (go: () => void) => void;
const now: Leave = (go) => go();

/** A name over one control. */
export function Field({
  name,
  children,
}: {
  name: string;
  children: ReactNode;
}) {
  const styles = useStyles();
  return (
    <View style={styles.field}>
      <Text style={styles.name}>{name}</Text>
      {children}
    </View>
  );
}

export function RestSwitch() {
  const styles = useStyles();
  const { restOn } = usePrefs();
  return (
    <SwitchRow
      title="Rest"
      accessibilityLabel="Start a rest after each set"
      value={restOn}
      onValueChange={(on) => set({ restOn: on })}
      style={styles.restHead}
    >
      <View style={styles.grow}>
        <Text role="title">Rest</Text>
        {!restOn && <Text role="small">Doesn't start after a set</Text>}
      </View>
    </SwitchRow>
  );
}

/** How long, and what you hear or feel at the end. */
export function RestMain({ onType }: { onType: () => void }) {
  const styles = useStyles();
  const { rest, alert, late } = usePrefs();
  return (
    <View style={styles.stack}>
      <RestDial
        min={15}
        seconds={rest}
        onChange={(s) => set({ rest: s })}
        onType={onType}
      />
      <Segmented
        label="When the rest ends"
        value={alert}
        onChange={(v) => set({ alert: v })}
        options={ALERTS}
      />
      {late && alert !== "silent" && (
        <Problem
          text="Alerts can be late"
          action="Allow"
          spoken="Allow exact alarms"
          onPress={() => set({ late: false })}
        />
      )}
    </View>
  );
}

/** Buzz and Ring only show once there's an alert for them. */
export function RestExtras({ onRests }: { onRests: () => void }) {
  const styles = useStyles();
  const { alert, buzz, rings, counts, restAwake, rests } = usePrefs();
  return (
    <View style={styles.stack}>
      {(alert === "vibrate" || alert === "both") && (
        <Field name="Buzz">
          <Segmented
            label="Buzz"
            value={buzz}
            onChange={(v) => set({ buzz: v })}
            options={[
              { value: "short", label: "Short" },
              { value: "long", label: "Long" },
            ]}
          />
        </Field>
      )}
      {alert !== "silent" && (
        <Field name="Alert me">
          <Segmented
            label="Alert me"
            value={rings}
            onChange={(v) => set({ rings: v })}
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
          value={counts}
          onChange={(v) => set({ counts: v })}
          options={[
            { value: "down", label: "Counts down" },
            { value: "up", label: "Counts up" },
          ]}
        />
      </Field>
      <View style={styles.rows}>
        <SwitchRow
          title="Keep screen on"
          accessibilityLabel="Keep screen on while you rest"
          value={restAwake}
          onValueChange={(on) => set({ restAwake: on })}
        />
        {rests.length > 0 && (
          <Row
            title="Rest by exercise"
            subtitle={`${rests.length} with their own`}
            chevron
            onPress={onRests}
          />
        )}
      </View>
    </View>
  );
}

/** The app has this page already. This one has made-up exercises in it. */
export function RestsPanel() {
  const { rests, rest } = usePrefs();
  if (rests.length === 0)
    return <Text role="small">Every exercise rests {timeLabel(rest)}.</Text>;
  return rests.map((r) => (
    <Row
      key={r.name}
      title={r.name}
      subtitle={timeLabel(r.seconds)}
      right={
        <Button
          label="Use default"
          kind="plain"
          accessibilityLabel={`Use the default rest for ${r.name}`}
          onPress={() => set({ rests: rests.filter((x) => x !== r) })}
        />
      }
    />
  ));
}

const MODES: { value: ThemeMode; label: string }[] = [
  { value: "system", label: "System" },
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
];

/** The two themes you have now. */
export function Orbs({ size }: { size: number }) {
  const styles = useStyles();
  const { light, dark, system, mode } = useAppearance();
  return (
    <View
      style={styles.orbs}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      {mode !== "dark" && (
        <ThemeOrb
          palette={paletteOf(light, "light", system)}
          scheme="light"
          size={size}
        />
      )}
      {mode !== "light" && (
        <ThemeOrb
          palette={paletteOf(dark, "dark", system)}
          scheme="dark"
          size={size}
        />
      )}
    </View>
  );
}

/** Light or dark right here. Themes and the bottom bar keep their page. */
export function LookPanel({
  title = false,
  leave = now,
}: {
  title?: boolean;
  leave?: Leave;
}) {
  const styles = useStyles();
  const router = useRouter();
  const { mode } = useAppearance();
  return (
    <View style={styles.stack}>
      <Pressable
        feedback="dim"
        onPress={() => leave(() => router.push("/settings/appearance"))}
        accessibilityRole="button"
        accessibilityLabel="Themes and navigation"
        style={styles.look}
      >
        <View style={styles.grow}>
          {title && <Text role="title">Look</Text>}
          <Text role={title ? "small" : "body"}>Themes and bottom bar</Text>
        </View>
        <Orbs size={40} />
      </Pressable>
      <Segmented
        label="Light or dark"
        value={mode}
        onChange={(v) => changeAppearance({ mode: v })}
        options={MODES}
      />
    </View>
  );
}

export function WhoPanel() {
  const { onlyMe } = usePrefs();
  return (
    <Field name="Who sees new workouts">
      <Segmented
        label="Who sees new workouts"
        value={onlyMe ? "me" : "friends"}
        onChange={(v) => set({ onlyMe: v === "me" })}
        options={[
          { value: "friends", label: "Friends" },
          { value: "me", label: "Only me", icon: "lock" },
        ]}
      />
    </Field>
  );
}

export function AlertsPanel() {
  const styles = useStyles();
  const { alerts, blocked } = usePrefs();
  return (
    <View style={styles.stack}>
      <Text style={styles.name}>Tell me when a friend</Text>
      {blocked && (
        <Problem
          text="Notifications are off on this phone"
          action="Turn on"
          spoken="Turn on notifications"
          onPress={() => set({ blocked: false })}
        />
      )}
      <View style={styles.rows}>
        {(Object.keys(FRIEND_ALERTS) as FriendAlert[]).map((key) => (
          <SwitchRow
            key={key}
            title={FRIEND_ALERTS[key]}
            accessibilityLabel={`A friend: ${FRIEND_ALERTS[key]}`}
            value={alerts[key]}
            onValueChange={(on) => set({ alerts: { ...alerts, [key]: on } })}
          />
        ))}
      </View>
    </View>
  );
}

export function InviteButton({ leave = now }: { leave?: Leave }) {
  const router = useRouter();
  return (
    <Button
      label="Invite someone new"
      kind="secondary"
      onPress={() => leave(() => router.push("/add-friend?who=new"))}
    />
  );
}

export function ZenPanel() {
  const styles = useStyles();
  const { zenAwake, zenEvery, zenQuiet, quietBlocked } = usePrefs();
  return (
    <View style={styles.rows}>
      <SwitchRow
        title="Open every workout in Zen"
        value={zenEvery}
        onValueChange={(on) => set({ zenEvery: on })}
      />
      <SwitchRow
        title="Quiet other apps"
        subtitle="Calls and alarms still ring"
        accessibilityLabel="Quiet other apps in Zen"
        value={zenQuiet}
        onValueChange={(on) => set({ zenQuiet: on })}
      />
      {zenQuiet && quietBlocked && (
        <View style={styles.inRows}>
          <Problem
            text="Android has to allow Do Not Disturb"
            action="Allow"
            spoken="Allow Do Not Disturb"
            onPress={() => set({ quietBlocked: false })}
          />
        </View>
      )}
      <SwitchRow
        title="Keep screen on"
        accessibilityLabel="Keep screen on in Zen"
        value={zenAwake}
        onValueChange={(on) => set({ zenAwake: on })}
      />
    </View>
  );
}

export function WeightsPanel({ leave = now }: { leave?: Leave }) {
  const styles = useStyles();
  const router = useRouter();
  const { unit } = usePrefs();
  return (
    <View style={styles.stack}>
      <Segmented
        label="Weight unit"
        value={unit}
        onChange={(v) => set({ unit: v })}
        options={[
          { value: "kg", label: "kg" },
          { value: "lb", label: "lb" },
        ]}
      />
      <View style={styles.rows}>
        <Row
          title="Bars and plates"
          chevron
          onPress={() => leave(() => router.push("/settings/gym"))}
        />
      </View>
    </View>
  );
}

export function ImportRow({ leave = now }: { leave?: Leave }) {
  const router = useRouter();
  const { skipped } = usePrefs();
  return (
    <Row
      title="Import from Hevy"
      subtitle={
        skipped > 0 ? `${skipped} skipped because you deleted them` : null
      }
      chevron
      onPress={() => leave(() => router.push("/settings/import-hevy"))}
    />
  );
}

export function NamePanel() {
  const styles = useStyles();
  const { name } = usePrefs();
  const [draft, setDraft] = useState(name);
  const changed = draft.trim() !== name && draft.trim() !== "";
  return (
    <Field name="Name your friends see">
      <TextField
        value={draft}
        onChangeText={setDraft}
        accessibilityLabel="Display name"
      />
      {changed && (
        <View style={styles.actions}>
          <Button
            label="Save name"
            kind="primary"
            onPress={() => set({ name: draft.trim() })}
          />
          <Button label="Cancel" kind="plain" onPress={() => setDraft(name)} />
        </View>
      )}
    </Field>
  );
}

export function SyncPanel() {
  const styles = useStyles();
  const { refused } = usePrefs();
  const [at, setAt] = useState<"idle" | "busy" | "done">("idle");
  return (
    <View style={styles.stack}>
      <View style={styles.sync}>
        <View style={styles.syncText} accessibilityLiveRegion="polite">
          <Text role="heading">{at === "busy" ? "Syncing" : "Synced"}</Text>
          <Text role="small">{at === "done" ? "Just now" : "2 min ago"}</Text>
        </View>
        <Button
          label="Sync now"
          kind="secondary"
          busy={at === "busy"}
          onPress={() => {
            setAt("busy");
            setTimeout(() => setAt("done"), 900);
          }}
        />
      </View>
      {refused.length > 0 && (
        <View style={styles.refused}>
          <Text style={styles.wrong}>
            {refused.length === 1
              ? "The server refused 1 change"
              : `The server refused ${refused.length} changes`}
          </Text>
          <Text role="small">They're still on this phone.</Text>
          {refused.map((r) => (
            <View key={r.id} style={styles.sync}>
              <View style={styles.syncText}>
                <Text style={styles.strong}>{r.what}</Text>
                <Text role="small">{r.why}</Text>
              </View>
              <Button
                label="Dismiss"
                kind="plain"
                accessibilityLabel={`Dismiss ${r.what}: ${r.why}`}
                onPress={() =>
                  set({
                    refused: prefs.get().refused.filter((x) => x.id !== r.id),
                  })
                }
              />
            </View>
          ))}
          {refused.length > 1 && (
            <Button
              label="Clear all"
              kind="plain"
              onPress={() => void clearRefused()}
            />
          )}
        </View>
      )}
    </View>
  );
}

export function DevicesPanel() {
  const styles = useStyles();
  const { devices } = usePrefs();
  return (
    <View style={styles.rows}>
      {devices.map((d) => (
        <Row
          key={d.id}
          title={d.name}
          subtitle={d.here ? "This phone" : d.about}
          right={
            d.here ? undefined : (
              <Button
                label="Revoke"
                kind="plain"
                accessibilityLabel={`Revoke ${d.name}`}
                onPress={() => void revoke(d.id, d.name)}
              />
            )
          }
        />
      ))}
      <Row title="Server" subtitle="https://lite.example.com" />
      <Row title="Signed in as" subtitle="@robin" />
    </View>
  );
}

/** Alone at the end, and it asks first. */
export function SignOut() {
  const styles = useStyles();
  return (
    <View style={styles.signOut}>
      <Button label="Sign out" kind="danger" onPress={() => void signOut()} />
    </View>
  );
}

function Problem(props: {
  text: string;
  action: string;
  spoken: string;
  onPress: () => void;
}) {
  const styles = useStyles();
  return (
    <View style={styles.problem}>
      <Text style={styles.syncText}>{props.text}</Text>
      <Button
        label={props.action}
        kind="primary"
        accessibilityLabel={props.spoken}
        onPress={props.onPress}
      />
    </View>
  );
}

const useStyles = themedStyles((c) => ({
  stack: { gap: 16 },
  grow: { flex: 1, minWidth: 0 },
  strong: { fontWeight: "600" },
  field: { gap: 10 },
  name: { fontWeight: "600" },
  restHead: {
    minHeight: 48,
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
  },
  // The app's rows bring their own 16 at the sides.
  rows: { marginHorizontal: -16 },
  inRows: { paddingHorizontal: 16, paddingVertical: 4 },
  look: {
    minHeight: 48,
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
  },
  orbs: { flexDirection: "row", gap: 6 },
  actions: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  sync: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
  },
  syncText: { flexGrow: 1, flexShrink: 1, flexBasis: 140 },
  refused: { gap: 8 },
  wrong: { fontWeight: "600", color: c.error },
  problem: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 12,
    borderRadius: 16,
    padding: 12,
    backgroundColor: c.secondary,
  },
  signOut: { alignItems: "center", paddingTop: 8 },
}));
