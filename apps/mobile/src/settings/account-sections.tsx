import type { SyncDiagnostics } from "@lite/core";
import { useRouter } from "expo-router";
import { useRef, useState } from "react";
import { View } from "react-native";
import type { AccountDevice } from "@/account/client";
import { thisDevice } from "@/account/this-device";
import { useAppStore } from "@/data/app-store";
import { DEMO } from "@/demo";
import { Button } from "@/ui/button";
import { Icon } from "@/ui/icon";
import { Pressable } from "@/ui/pressable";
import { dropQuestion } from "@/ui/question";
import { Text, themedStyles } from "@/ui/theme";
import { accountApi } from "./account-api";
import { confirmAction, notify } from "./confirm";
import { notifyFailure } from "./failure";
import { useDevices, useEngineState, useMounted } from "./hooks";
import { Line } from "./line";
import {
  accountStatus,
  deviceSubtitle,
  plural,
  serverHost,
  syncSummary,
} from "./logic";

const deviceName = (d: AccountDevice) => d.name.trim() || "Unnamed phone";

/** The way to invite someone who has no account on your server. */
export function InviteButton() {
  const router = useRouter();
  return (
    <Button
      label="Invite someone new"
      kind="secondary"
      onPress={() => router.push("/add-friend?who=new")}
    />
  );
}

/** Your name, whether everything synced, and the way to the account's page. */
export function AccountRow({
  name,
  diag,
}: {
  name: string;
  /** Undefined until it's read. */
  diag: SyncDiagnostics | undefined;
}) {
  const styles = useStyles();
  const router = useRouter();
  const app = useAppStore();
  const { state, nowMs } = useEngineState();
  const status = !diag
    ? null
    : // The demo has no server to sync with.
      DEMO
      ? { text: `@${app.session.user.username}`, wrong: false }
      : accountStatus(diag, syncSummary(diag, state, nowMs));
  return (
    <Pressable
      feedback="dim"
      onPress={() => router.push("/settings/account")}
      accessibilityRole="button"
      accessibilityLabel={`Account, ${name}${status ? `. ${status.text}` : ""}`}
      style={styles.me}
    >
      <View style={styles.avatar}>
        <Text role="value" allowFontScaling={false} style={styles.letter}>
          {[...name.trim()][0]?.toUpperCase() ?? "?"}
        </Text>
      </View>
      <View style={styles.grow}>
        <Text role="title">{name}</Text>
        {status && (
          <Text role="small" style={status.wrong && styles.wrong}>
            {status.text}
          </Text>
        )}
      </View>
      <Icon name="chevron_right" color="muted" />
    </Pressable>
  );
}

/** This phone, then the others signed in to this account. Removing one signs it out there. */
export function PhonesSection() {
  const styles = useStyles();
  const app = useAppStore();
  const mounted = useMounted();
  const { state, reload, remove: forget } = useDevices();
  const [removing, setRemoving] = useState<string | null>(null);
  // A ref, so a second tap while the confirm is open doesn't stack another.
  const confirming = useRef(false);

  const remove = async (device: AccountDevice) => {
    if (removing || confirming.current) return;
    const name = deviceName(device);
    confirming.current = true;
    const ok = await confirmAction({
      title: `Remove ${name}?`,
      message: "It's signed out and stops syncing.",
      confirm: "Remove",
      destructive: true,
    });
    confirming.current = false;
    if (!ok || !mounted.current) return;
    setRemoving(device.id);
    const r = await accountApi(app.session).revokeDevice(device.id);
    const gone = r.ok || r.kind === "not_found";
    if (mounted.current) {
      setRemoving(null);
      if (gone) forget(device.id);
    }
    // Also after you leave the page: that phone is still signed in. Not after you
    // sign out, when it's no longer about your account.
    if (!gone && (mounted.current || r.kind !== "unauthorized"))
      notify(`Couldn't remove ${name}`, r.message);
  };

  if (state.kind === "error")
    return (
      <View>
        <Line title={thisDevice.name} detail="This phone" />
        <Line title="Couldn't load your other phones" detail={state.message}>
          <Button label="Try again" kind="plain" onPress={reload} />
        </Line>
      </View>
    );
  if (state.kind === "loading")
    return (
      <View>
        <Line title={thisDevice.name} detail="This phone" />
        <View style={styles.loading}>
          <Text role="small" accessibilityState={{ busy: true }}>
            Looking for your other phones
          </Text>
        </View>
      </View>
    );
  return (
    <View>
      {state.devices.map((d) => {
        const here = d.current || d.id === app.session.deviceId;
        return (
          <Line
            key={d.id}
            title={deviceName(d)}
            detail={here ? "This phone" : deviceSubtitle(d, Date.now())}
            strong={here}
          >
            {!here && (
              <Button
                label="Remove"
                kind="plain"
                busy={removing === d.id}
                disabled={removing !== null && removing !== d.id}
                accessibilityLabel={`Remove ${deviceName(d)}`}
                onPress={() => void remove(d)}
              />
            )}
          </Line>
        );
      })}
    </View>
  );
}

/** Signs out here. The server forgets this phone, and the workouts stay on it. */
export function SignOutSection({ pending }: { pending: number }) {
  const styles = useStyles();
  const app = useAppStore();
  const mounted = useMounted();
  const [busy, setBusy] = useState(false);
  const confirming = useRef(false);
  const host = serverHost(app.session.serverUrl);
  // Plain HTTP is worth seeing.
  const shownServer = /^http:/i.test(app.session.serverUrl)
    ? `http://${host}`
    : host;
  const username = app.session.user.username;

  const signOut = async () => {
    if (busy || confirming.current) return;
    confirming.current = true;
    const ok = await confirmAction({
      title: "Sign out?",
      message:
        pending > 0
          ? `${plural(pending, "unsynced change")} will upload when you sign back in as @${username}.`
          : "Your workouts stay on this phone.",
      confirm: "Sign out",
      destructive: true,
    });
    confirming.current = false;
    if (!ok || !mounted.current) return;
    setBusy(true);
    // The server step runs inside app.signOut, so the server closing this
    // token isn't mistaken for an expired sign-in.
    const done = await app.signOut(async () => {
      let r: Awaited<ReturnType<ReturnType<typeof accountApi>["signOut"]>>;
      try {
        r = await accountApi(app.session).signOut();
      } catch (e) {
        if (mounted.current) {
          notifyFailure(
            "Couldn't sign out",
            e,
            "You're still signed in. Try again.",
          );
        }
        return false;
      }
      // unauthorized: the server already forgot this token, which is the goal.
      if (r.ok || r.kind === "unauthorized") return true;
      if (!mounted.current) return false;
      // A Remove tapped meanwhile would answer this one for you.
      dropQuestion();
      const offline = r.kind === "unreachable" || r.kind === "unavailable";
      return confirmAction({
        title: "Sign out on this phone only?",
        message: `${offline ? `Couldn't reach ${host}.` : r.message} This phone stays in your list of phones.`,
        confirm: "Sign out anyway",
        destructive: true,
      });
    });
    if (!done && mounted.current) setBusy(false);
  };

  return (
    <View style={styles.signOut}>
      <Button
        label="Sign out"
        kind="danger"
        busy={busy}
        onPress={() => void signOut()}
      />
      <Text role="small" accessibilityLabel={`Your server, ${shownServer}`}>
        {shownServer}
      </Text>
    </View>
  );
}

const useStyles = themedStyles((c) => ({
  // As tall as one more phone.
  loading: { minHeight: 56, justifyContent: "center" },
  signOut: { alignItems: "center", gap: 4, paddingTop: 8 },
  me: {
    minHeight: 64,
    paddingRight: 16,
    flexDirection: "row",
    alignItems: "center",
    gap: 14,
  },
  avatar: {
    width: 52,
    height: 52,
    borderRadius: 26,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: c.accent,
  },
  letter: { color: c.onAccent },
  grow: { flex: 1, minWidth: 0 },
  wrong: { color: c.error },
}));
