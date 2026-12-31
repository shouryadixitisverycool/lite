import type { SyncDiagnostics } from "@lite/core";
import { useRouter } from "expo-router";
import { useRef, useState } from "react";
import { ActivityIndicator, View } from "react-native";
import type { AccountDevice } from "@/account/client";
import { thisDevice } from "@/account/this-device";
import { useAppStore } from "@/data/app-store";
import { DEMO } from "@/demo";
import { Button } from "@/ui/button";
import { Icon } from "@/ui/icon";
import { Pressable } from "@/ui/pressable";
import { dropQuestion } from "@/ui/question";
import { Text, themedStyles, useColors } from "@/ui/theme";
import { accountApi } from "./account-api";
import { Note, Row } from "./components";
import { confirmAction, notify } from "./confirm";
import { notifyFailure } from "./failure";
import { useDevices, useEngineState, useMounted } from "./hooks";
import {
  accountStatus,
  deviceSubtitle,
  plural,
  serverHost,
  syncSummary,
} from "./logic";
import { Card } from "./page";

const deviceName = (d: AccountDevice) => d.name.trim() || "Unnamed device";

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
        <Text allowFontScaling={false} style={styles.letter}>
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

/** Every phone signed in to this account, and to which server. Revoking one signs it out there. */
export function DevicesSection() {
  const styles = useStyles();
  const c = useColors();
  const app = useAppStore();
  const mounted = useMounted();
  const { state, reload, remove } = useDevices();
  const [revoking, setRevoking] = useState<string | null>(null);
  // A ref, so a second tap while the confirm is open doesn't stack another.
  const confirming = useRef(false);

  const revoke = async (device: AccountDevice) => {
    if (revoking || confirming.current) return;
    const name = deviceName(device);
    confirming.current = true;
    const ok = await confirmAction({
      title: `Revoke ${name}?`,
      message: "It's signed out and stops syncing.",
      confirm: "Revoke",
      destructive: true,
    });
    confirming.current = false;
    if (!ok || !mounted.current) return;
    setRevoking(device.id);
    const r = await accountApi(app.session).revokeDevice(device.id);
    const gone = r.ok || r.kind === "not_found";
    if (mounted.current) {
      setRevoking(null);
      if (gone) remove(device.id);
    }
    // Also after you leave the page: that phone is still signed in. Not after you
    // sign out, when it's no longer about your account.
    if (!gone && (mounted.current || r.kind !== "unauthorized"))
      notify(`Couldn't revoke ${name}`, r.message);
  };

  const { serverUrl, user } = app.session;
  return (
    <Card tight>
      {state.kind === "loading" && (
        <View
          accessible
          accessibilityLabel="Loading devices…"
          accessibilityState={{ busy: true }}
        >
          {/* This device's own row, unseen, so its text wraps like the one that replaces it. */}
          <View
            style={styles.unseen}
            importantForAccessibility="no-hide-descendants"
            accessibilityElementsHidden
          >
            <Row title={thisDevice.name} subtitle="This device" />
          </View>
          <View style={styles.loading}>
            <ActivityIndicator color={c.primary} />
            <Text style={styles.muted}>Loading devices…</Text>
          </View>
        </View>
      )}
      {state.kind === "error" && (
        <View style={styles.failed}>
          <Note text={state.message} />
          <View style={styles.actions}>
            <Button label="Try again" kind="secondary" onPress={reload} />
          </View>
        </View>
      )}
      {state.kind === "ready" &&
        state.devices.map((d) => {
          const current = d.current || d.id === app.session.deviceId;
          return (
            <Row
              key={d.id}
              title={deviceName(d)}
              subtitle={current ? "This device" : deviceSubtitle(d, Date.now())}
              right={
                current ? undefined : (
                  <Button
                    label="Revoke"
                    kind="plain"
                    busy={revoking === d.id}
                    disabled={revoking !== null && revoking !== d.id}
                    accessibilityLabel={`Revoke ${deviceName(d)}`}
                    onPress={() => void revoke(d)}
                  />
                )
              }
            />
          );
        })}
      <Row title="Server" subtitle={serverUrl} />
      <Row title="Signed in as" subtitle={`@${user.username}`} />
    </Card>
  );
}

/** Signs out here. The server forgets this device; the workouts stay on the phone. */
export function SignOutSection({ pending }: { pending: number }) {
  const styles = useStyles();
  const app = useAppStore();
  const mounted = useMounted();
  const [busy, setBusy] = useState(false);
  const confirming = useRef(false);
  const host = serverHost(app.session.serverUrl);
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
      // A Revoke tapped meanwhile would answer this one for you.
      dropQuestion();
      const offline = r.kind === "unreachable" || r.kind === "unavailable";
      return confirmAction({
        title: "Sign out on this phone only?",
        message: `${offline ? `Couldn't reach ${host}.` : r.message} This phone stays in your device list.`,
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
    </View>
  );
}

const useStyles = themedStyles((c) => ({
  muted: { fontSize: 13, color: c.muted },
  actions: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 8,
  },
  unseen: { opacity: 0 },
  loading: {
    position: "absolute",
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 10,
  },
  failed: { paddingHorizontal: 16, paddingVertical: 8, gap: 12 },
  signOut: { alignItems: "center", paddingTop: 8 },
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
  letter: { fontSize: 22, fontWeight: "700", color: c.onAccent },
  grow: { flex: 1, minWidth: 0 },
  wrong: { color: c.error },
}));
