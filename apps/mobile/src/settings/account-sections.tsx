import { useRef, useState } from "react";
import { ActivityIndicator, View } from "react-native";
import type { AccountDevice } from "@/account/client";
import { useAppStore } from "@/data/app-store";
import { expiresLabel } from "@/friends/logic";
import { Button } from "@/ui/button";
import { Text, themedStyles, useColors } from "@/ui/theme";
import { accountApi } from "./account-api";
import { Block, Divider, Note, Row, Section } from "./components";
import { confirmAction, notify } from "./confirm";
import { useDevices, useMounted } from "./hooks";
import { deviceSubtitle, plural, serverHost } from "./logic";
import { shareLabel, shareText } from "./share-text";

type Invite =
  | { kind: "idle" }
  | { kind: "busy" }
  | { kind: "error"; message: string }
  | { kind: "ready"; code: string; expiresAt: string };

const deviceName = (d: AccountDevice) => d.name.trim() || "Unnamed device";

/** Which server you're on, and a sign-up code so a friend can join it. */
export function ServerSection() {
  const styles = useStyles();
  const app = useAppStore();
  const mounted = useMounted();
  const [invite, setInvite] = useState<Invite>({ kind: "idle" });
  const [copied, setCopied] = useState(false);
  const { serverUrl, user } = app.session;
  const host = serverHost(serverUrl);

  const create = () => {
    if (invite.kind === "busy") return;
    setInvite({ kind: "busy" });
    setCopied(false);
    void accountApi(app.session)
      .createServerInvite()
      .then((r) => {
        if (!mounted.current) return;
        setInvite(
          r.ok
            ? { kind: "ready", code: r.code, expiresAt: r.expiresAt }
            : { kind: "error", message: r.message },
        );
      });
  };

  const share = (code: string) =>
    void shareText(
      `Join me on lite. Open the app, choose "Create account", and enter the server ${serverUrl} with the invite code ${code}.`,
    ).then((r) => {
      if (!mounted.current) return;
      if (r === "copied") setCopied(true);
      if (r === "failed") notify("Couldn't share the code", code);
    });

  return (
    <Section title="Server">
      <Row title="Server" subtitle={serverUrl} />
      <Divider />
      <Row title="Signed in as" subtitle={`@${user.username}`} />
      <Divider />
      <Block>
        <Text style={styles.title}>Invite a friend to {host}</Text>
        <Text style={styles.muted}>
          A one-time code they enter when creating their account. It's the only
          way to sign up on a lite server.
        </Text>
        {invite.kind === "ready" ? (
          <View style={styles.codeBox}>
            <Text
              style={styles.code}
              numberOfLines={1}
              adjustsFontSizeToFit
              selectable
              accessibilityLabel={`Invite code ${invite.code}`}
            >
              {invite.code}
            </Text>
            <Text style={styles.muted}>
              {[expiresLabel(invite.expiresAt, Date.now()), "Works once"]
                .filter(Boolean)
                .join(" · ")}
            </Text>
            <View style={styles.actions}>
              <Button
                label={shareLabel}
                kind="primary"
                onPress={() => share(invite.code)}
              />
              <Button label="New code" kind="plain" onPress={create} />
            </View>
            {copied && (
              <Text style={styles.ok} accessibilityLiveRegion="polite">
                Copied, with the server address.
              </Text>
            )}
          </View>
        ) : (
          <View style={styles.actions}>
            <Button
              label="Generate server invite code"
              kind="secondary"
              busy={invite.kind === "busy"}
              onPress={create}
            />
          </View>
        )}
        {invite.kind === "error" && (
          <Text style={styles.error} accessibilityRole="alert">
            {invite.message}
          </Text>
        )}
      </Block>
    </Section>
  );
}

/** Every phone signed in to this account. Revoking one signs it out on the server. */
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
      message:
        "It's signed out and stops syncing. Workouts already on it stay there until someone signs in again.",
      confirm: "Revoke",
      destructive: true,
    });
    confirming.current = false;
    if (!ok || !mounted.current) return;
    setRevoking(device.id);
    const r = await accountApi(app.session).revokeDevice(device.id);
    if (!mounted.current) return;
    setRevoking(null);
    if (r.ok || r.kind === "not_found") return remove(device.id);
    notify(`Couldn't revoke ${name}`, r.message);
  };

  const footer =
    state.kind === "ready" && state.devices.length > 1
      ? `${plural(state.devices.length, "device")} signed in. Revoke one you no longer use.`
      : null;

  return (
    <Section title="Devices" footer={footer}>
      {state.kind === "loading" && (
        <View style={styles.center}>
          <ActivityIndicator color={c.primary} />
          <Text style={styles.muted}>Loading devices…</Text>
        </View>
      )}
      {state.kind === "error" && (
        <Block>
          <Note tone="warn" text={state.message} />
          <View style={styles.actions}>
            <Button label="Retry" kind="secondary" onPress={reload} />
          </View>
        </Block>
      )}
      {state.kind === "ready" &&
        state.devices.map((d, i) => {
          const current = d.current || d.id === app.session.deviceId;
          return (
            <View key={d.id}>
              {i > 0 && <Divider />}
              <Row
                title={deviceName(d)}
                subtitle={deviceSubtitle(d, Date.now())}
                right={
                  current ? (
                    <View style={styles.thisDevice}>
                      <Text style={styles.thisDeviceText}>This device</Text>
                    </View>
                  ) : (
                    <Button
                      label="Revoke"
                      kind="danger"
                      busy={revoking === d.id}
                      disabled={revoking !== null && revoking !== d.id}
                      accessibilityLabel={`Revoke ${deviceName(d)}`}
                      onPress={() => void revoke(d)}
                    />
                  )
                }
              />
            </View>
          );
        })}
    </Section>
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
      message: `Your workouts stay on this phone. ${
        pending === 1
          ? `1 change that hasn't synced yet uploads when you sign back in as @${username}.`
          : pending > 1
            ? `${plural(pending, "change")} that haven't synced yet upload when you sign back in as @${username}.`
            : `Sign back in as @${username} to pick up where you left off.`
      } Signing in to a different account replaces them.`,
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
        if (mounted.current) notify("Couldn't sign out", String(e));
        return false;
      }
      // unauthorized: the server already forgot this token, which is the goal.
      if (r.ok || r.kind === "unauthorized") return true;
      if (!mounted.current) return false;
      const offline = r.kind === "unreachable" || r.kind === "unavailable";
      return confirmAction({
        title: offline
          ? `Couldn't reach ${host}`
          : "Couldn't sign out on the server",
        message: `${offline ? "" : `${r.message} `}Sign out on this phone anyway? This device stays in your device list until you revoke it from another device.`,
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
      <Text style={styles.signOutNote}>
        Workouts stay on this phone after you sign out.
      </Text>
    </View>
  );
}

const useStyles = themedStyles((c) => ({
  title: { fontSize: 16, fontWeight: "600" },
  muted: { fontSize: 13, color: c.muted },
  error: { fontSize: 14, color: c.error },
  ok: { fontSize: 13, color: c.success },
  actions: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 8,
  },
  codeBox: {
    gap: 8,
    padding: 16,
    borderRadius: 12,
    borderWidth: 1,
    borderStyle: "dashed",
    borderColor: c.primary,
    backgroundColor: c.background,
  },
  code: {
    fontSize: 32,
    fontWeight: "700",
    letterSpacing: 4,
    textAlign: "center",
    color: c.primary,
  },
  center: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 10,
    padding: 20,
  },
  thisDevice: {
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 10,
    backgroundColor: c.secondary,
  },
  thisDeviceText: { fontSize: 12, fontWeight: "600" },
  signOut: { alignItems: "center", gap: 4, paddingTop: 4 },
  signOutNote: { fontSize: 13, color: c.muted, textAlign: "center" },
}));
