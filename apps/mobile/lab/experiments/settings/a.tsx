import { useLocalSearchParams, useRouter } from "expo-router";
import { useState } from "react";
import { View } from "react-native";
import { Row } from "@/settings/components";
import { Icon } from "@/ui/icon";
import { Pressable } from "@/ui/pressable";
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
import { alertsOn, prefs, usePrefs } from "./prefs";

/** Rest and looks are what people change, so they work right here. The rest is four rows that say what's set. */
export default function SettingsA() {
  const { page } = useLocalSearchParams<{ page?: string }>();
  return page ? <Under page={page} /> : <Top />;
}

function useOpen() {
  const router = useRouter();
  return (page: string) =>
    router.push({ pathname: "/settings", params: { page } });
}

function Top() {
  const styles = useStyles();
  const open = useOpen();
  const p = usePrefs();
  const [typing, setTyping] = useState(false);
  const wrong = p.refused.length;
  const status = wrong > 0 ? `${wrong} changes didn't sync` : "Synced";
  const zen = [
    p.zenEvery && "Every workout",
    p.zenQuiet && "Quiet",
    p.zenAwake && "Screen on",
  ].filter(Boolean);
  const extras = [
    p.counts === "down" ? "Counts down" : "Counts up",
    p.alert !== "silent" && p.rings === "on" && "rings until you stop it",
    p.restAwake && "screen on",
  ].filter(Boolean);
  return (
    <Page title="Settings">
      <Pressable
        feedback="dim"
        onPress={() => open("account")}
        accessibilityRole="button"
        accessibilityLabel={`Account, ${p.name}. ${status}`}
        style={styles.me}
      >
        <Avatar name={p.name} size={52} />
        <View style={styles.grow}>
          <Text role="title">{p.name}</Text>
          <Text role="small" style={wrong > 0 && styles.wrong}>
            {status}
          </Text>
        </View>
        <Icon name="chevron_right" color="muted" />
      </Pressable>
      <Card>
        <RestSwitch />
        {p.restOn && (
          <>
            <RestMain onType={() => setTyping(true)} />
            <Pressable
              feedback="dim"
              onPress={() => open("rest")}
              accessibilityRole="button"
              accessibilityLabel={`More about rest. ${extras.join(", ")}`}
              style={styles.more}
            >
              <Text role="small" style={styles.grow}>
                {extras.join(", ")}
              </Text>
              <Icon name="chevron_right" color="muted" />
            </Pressable>
          </>
        )}
      </Card>
      <Card>
        <LookPanel title />
      </Card>
      <Card tight>
        <Row
          title="Friends"
          subtitle={
            p.blocked
              ? "Notifications are off"
              : `${p.onlyMe ? "Only you see new workouts" : "They see new workouts"}, ${alertsOn(p.alerts)} alerts`
          }
          chevron
          onPress={() => open("friends")}
        />
        <Row
          title="Zen"
          subtitle={zen.join(", ") || "Nothing on"}
          chevron
          onPress={() => open("zen")}
        />
        <Row
          title="Weights"
          subtitle={`${p.unit}, bars and plates`}
          chevron
          onPress={() => open("weights")}
        />
        <ImportRow />
      </Card>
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

function Under({ page }: { page: string }) {
  const open = useOpen();
  switch (page) {
    case "rest":
      return (
        <Page title="Rest" back>
          <Card>
            <RestExtras onRests={() => open("rests")} />
          </Card>
        </Page>
      );
    case "rests":
      return (
        <Page title="Rest by exercise" back>
          <Card tight>
            <RestsPanel />
          </Card>
        </Page>
      );
    case "friends":
      return (
        <Page title="Friends" back>
          <Card>
            <WhoPanel />
          </Card>
          <Card>
            <AlertsPanel />
          </Card>
          <InviteButton />
        </Page>
      );
    case "zen":
      return (
        <Page title="Zen" back>
          <Card>
            <ZenPanel />
          </Card>
        </Page>
      );
    case "weights":
      return (
        <Page title="Weights" back>
          <Card>
            <WeightsPanel />
          </Card>
        </Page>
      );
    default:
      return (
        <Page title="Account" back>
          <Card>
            <SyncPanel />
          </Card>
          <Card>
            <NamePanel />
          </Card>
          <Card>
            <DevicesPanel />
          </Card>
          <SignOut />
        </Page>
      );
  }
}

const useStyles = themedStyles((c) => ({
  grow: { flex: 1, minWidth: 0 },
  me: {
    minHeight: 64,
    paddingRight: 16,
    flexDirection: "row",
    alignItems: "center",
    gap: 14,
  },
  wrong: { color: c.error },
  more: {
    minHeight: 48,
    marginBottom: -8,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
}));
