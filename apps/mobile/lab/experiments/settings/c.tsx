import { useState } from "react";
import { View } from "react-native";
import { Segmented } from "@/ui/segmented";
import { Text, themedStyles } from "@/ui/theme";
import { RestPad } from "../../menus/rest";
import { Avatar, Card, Page } from "./frame";
import {
  AlertsPanel,
  DevicesPanel,
  ImportRow,
  InviteButton,
  LookPanel,
  NamePanel,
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
import { prefs, usePrefs } from "./prefs";

type Tab = "workout" | "app" | "account";

/** Three short pages side by side. Nothing hides, except what another setting switches off. */
export default function SettingsC() {
  const styles = useStyles();
  const p = usePrefs();
  const [tab, setTab] = useState<Tab>("workout");
  const [typing, setTyping] = useState(false);
  const [rests, setRests] = useState(false);
  return (
    <Page title="Settings">
      <View style={styles.tabs}>
        <Segmented
          label="Settings for"
          value={tab}
          onChange={setTab}
          options={[
            { value: "workout", label: "Workout" },
            { value: "app", label: "App" },
            { value: "account", label: "Account" },
          ]}
        />
      </View>
      {tab === "workout" && (
        <>
          <Card>
            <RestSwitch />
            {p.restOn && (
              <>
                <RestMain onType={() => setTyping(true)} />
                <RestExtras onRests={() => setRests(!rests)} />
                {rests && (
                  <View style={styles.rows}>
                    <RestsPanel />
                  </View>
                )}
              </>
            )}
          </Card>
          <Card>
            <Text role="title">Zen</Text>
            <ZenPanel />
          </Card>
          <Card>
            <Text role="title">Weights</Text>
            <WeightsPanel />
          </Card>
        </>
      )}
      {tab === "app" && (
        <>
          <Card>
            <LookPanel title />
          </Card>
          <Card>
            <Text role="title">Friends</Text>
            <WhoPanel />
            <AlertsPanel />
          </Card>
        </>
      )}
      {tab === "account" && (
        <>
          <View style={styles.me}>
            <Avatar name={p.name} size={52} />
            <Text role="title" style={styles.grow}>
              {p.name}
            </Text>
          </View>
          <Card>
            <SyncPanel />
          </Card>
          <Card>
            <NamePanel />
          </Card>
          <Card>
            <DevicesPanel />
            <InviteButton />
          </Card>
          <Card tight>
            <ImportRow />
          </Card>
          <SignOut />
        </>
      )}
      {typing && (
        <RestPad
          title="Rest"
          seconds={p.rest}
          onDone={(rest) => {
            setTyping(false);
            prefs.set({ rest });
          }}
          onClose={() => setTyping(false)}
        />
      )}
    </Page>
  );
}

const useStyles = themedStyles(() => ({
  grow: { flex: 1 },
  tabs: { paddingVertical: 4 },
  rows: { marginHorizontal: -16 },
  me: {
    flexDirection: "row",
    alignItems: "center",
    gap: 14,
    paddingVertical: 4,
  },
}));
