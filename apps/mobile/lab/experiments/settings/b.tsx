import { type ReactNode, useState } from "react";
import { View } from "react-native";
import { useAppearance } from "@/ui/appearance";
import { useLargeText } from "@/ui/large-text";
import { Pressable } from "@/ui/pressable";
import { Text, themedStyles } from "@/ui/theme";
import { timeLabel } from "@/workout/stopwatch";
import { RestPad } from "../../menus/rest";
import { MenuSheet } from "../../menus/sheet";
import { Avatar, Card, Page } from "./frame";
import {
  AlertsPanel,
  DevicesPanel,
  ImportRow,
  InviteButton,
  LookPanel,
  NamePanel,
  Orbs,
  RestExtras,
  RestMain,
  RestSwitch,
  RestsPanel,
  SignOut,
  SyncPanel,
  WeightsPanel,
  WhoPanel,
  ZenPanel,
} from "./panels";
import { ALERTS, alertsOn, prefs, usePrefs } from "./prefs";

const TITLES = {
  rest: "",
  pad: "",
  rests: "Rest by exercise",
  look: "Look",
  friends: "Friends",
  zen: "Zen",
  weights: "Weights",
  account: "Account",
};
type Sheet = keyof typeof TITLES;

/** Each tile is its setting: read it from across the room, tap it to change it. No pages in between. */
export default function SettingsB() {
  const styles = useStyles();
  const large = useLargeText();
  const p = usePrefs();
  const { mode } = useAppearance();
  // The last one stays drawn while its sheet slides away.
  const [shown, setShown] = useState<Sheet>("rest");
  const [up, setUp] = useState(false);
  const open = (sheet: Sheet) => {
    setShown(sheet);
    setUp(true);
  };
  const close = () => setUp(false);
  const leave = (go: () => void) => {
    close();
    go();
  };
  const wrong = p.refused.length;
  const alert = ALERTS.find((a) => a.value === p.alert)?.label ?? "";
  const half = large ? styles.whole : styles.half;
  return (
    <Page title="Settings">
      <Tile
        spoken={`Rest, ${p.restOn ? `${timeLabel(p.rest)}, ${alert}` : "off"}`}
        style={styles.rest}
        onPress={() => open("rest")}
      >
        <View>
          <Text style={styles.name}>Rest</Text>
          <Text role="small" style={styles.onAccent}>
            {p.restOn ? alert : "Doesn't start"}
          </Text>
        </View>
        <Text
          role="readout"
          numberOfLines={1}
          adjustsFontSizeToFit
          maxFontSizeMultiplier={1.3}
          style={styles.onAccent}
        >
          {p.restOn ? timeLabel(p.rest) : "Off"}
        </Text>
      </Tile>
      <View style={styles.grid}>
        <Tile
          name="Look"
          spoken={`Look, ${mode}`}
          style={half}
          onPress={() => open("look")}
        >
          <Orbs size={48} />
        </Tile>
        <Tile
          name="Weights"
          spoken={`Weights, ${p.unit}`}
          style={half}
          onPress={() => open("weights")}
        >
          <Text role="timer" maxFontSizeMultiplier={1.3} style={styles.big}>
            {p.unit}
          </Text>
        </Tile>
        <Tile
          name="Friends"
          about={p.onlyMe ? "Only you see workouts" : "They see workouts"}
          wrong={p.blocked ? "Notifications are off" : undefined}
          spoken={`Friends, ${alertsOn(p.alerts)} alerts on`}
          style={half}
          onPress={() => open("friends")}
        >
          <Text role="date">{alertsOn(p.alerts)} alerts</Text>
        </Tile>
        <Tile
          name="Zen"
          about={p.zenQuiet ? "Quiets other apps" : "Other apps can ring"}
          spoken={`Zen, ${p.zenEvery ? "every workout" : "when you ask"}`}
          style={half}
          onPress={() => open("zen")}
        >
          <Text role="date">{p.zenEvery ? "Always" : "By hand"}</Text>
        </Tile>
      </View>
      <Tile
        spoken={`Account, ${p.name}`}
        style={styles.account}
        onPress={() => open("account")}
      >
        <Avatar name={p.name} size={48} />
        <View style={styles.grow}>
          <Text role="heading">{p.name}</Text>
          <Text role="small" style={wrong > 0 && styles.wrong}>
            {wrong > 0 ? `${wrong} changes didn't sync` : "Synced"}
          </Text>
        </View>
      </Tile>
      <Card tight>
        <ImportRow />
      </Card>
      <MenuSheet visible={up && shown !== "pad"} onClose={close}>
        {TITLES[shown] !== "" && (
          <Text role="title" accessibilityRole="header">
            {TITLES[shown]}
          </Text>
        )}
        {shown === "rest" && (
          <>
            <RestSwitch />
            {p.restOn && (
              <>
                <RestMain onType={() => open("pad")} />
                <RestExtras onRests={() => open("rests")} />
              </>
            )}
          </>
        )}
        {shown === "rests" && (
          <View style={styles.rows}>
            <RestsPanel />
          </View>
        )}
        {shown === "look" && <LookPanel leave={leave} />}
        {shown === "friends" && (
          <>
            <WhoPanel />
            <AlertsPanel />
            <InviteButton leave={leave} />
          </>
        )}
        {shown === "zen" && <ZenPanel />}
        {shown === "weights" && <WeightsPanel leave={leave} />}
        {shown === "account" && (
          <>
            <SyncPanel />
            <NamePanel />
            <DevicesPanel />
            <SignOut />
          </>
        )}
      </MenuSheet>
      {up && shown === "pad" && (
        <RestPad
          title="Rest"
          seconds={p.rest}
          onDone={(rest) => {
            prefs.set({ rest });
            open("rest");
          }}
          onClose={() => open("rest")}
        />
      )}
    </Page>
  );
}

function Tile({
  name,
  about,
  wrong,
  spoken,
  style,
  onPress,
  children,
}: {
  name?: string;
  about?: string;
  wrong?: string | undefined;
  spoken: string;
  style: object;
  onPress: () => void;
  children: ReactNode;
}) {
  const styles = useStyles();
  return (
    <Pressable
      haptic="tap"
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={wrong ? `${spoken}. ${wrong}` : spoken}
      style={[styles.tile, style]}
    >
      {children}
      {name && (
        <View>
          <Text style={styles.strong}>{name}</Text>
          {(wrong ?? about) && (
            <Text role="small" style={wrong !== undefined && styles.wrong}>
              {wrong ?? about}
            </Text>
          )}
        </View>
      )}
    </Pressable>
  );
}

const useStyles = themedStyles((c) => ({
  grow: { flex: 1, minWidth: 0 },
  strong: { fontWeight: "600" },
  wrong: { color: c.error },
  tile: {
    borderRadius: 28,
    padding: 18,
    justifyContent: "space-between",
    gap: 16,
    backgroundColor: c.surface,
  },
  rest: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    columnGap: 16,
    rowGap: 0,
    backgroundColor: c.accent,
  },
  onAccent: { color: c.onAccent },
  name: { fontSize: 24, fontWeight: "700", color: c.onAccent },
  grid: { flexDirection: "row", flexWrap: "wrap", gap: 12 },
  half: { flexGrow: 1, flexBasis: "45%", minHeight: 136 },
  whole: { flexBasis: "100%" },
  big: { lineHeight: 64 },
  account: { flexDirection: "row", alignItems: "center" },
  rows: { marginHorizontal: -16 },
}));
