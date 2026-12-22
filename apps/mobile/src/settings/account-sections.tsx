import { useRef, useState } from "react";
import { View } from "react-native";
import type { AccountDevice } from "@/account/client";
import { useAppStore } from "@/data/app-store";
import { expiresLabel } from "@/friends/logic";
import { Hold } from "@/space/hold";
import { Key } from "@/space/key";
import { Blank, Fault, Heading, Line } from "@/space/page";
import { Text, themedStyles } from "@/ui/theme";
import { accountApi } from "./account-api";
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
  const { serverUrl } = app.session;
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
    <View style={styles.block}>
      <View style={styles.row}>
        <View style={styles.grow}>
          <Text style={styles.title}>Sign-up code</Text>
          <Text style={styles.muted}>{host}</Text>
        </View>
        {invite.kind === "ready" ? (
          <>
            <Key glyph="sync" size={48} onPress={create} a11y="New code" />
            <Key
              glyph={copied ? "check" : "share"}
              tone="ink"
              size={48}
              onPress={() => share(invite.code)}
              a11y={copied ? "Copied" : shareLabel}
            />
          </>
        ) : (
          <Key
            glyph="plus"
            busy={invite.kind === "busy"}
            onPress={create}
            a11y="Generate server invite code"
          />
        )}
      </View>
      {invite.kind === "ready" && (
        <>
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
              .join("  ")}
          </Text>
        </>
      )}
      {invite.kind === "error" && <Fault text={invite.message} />}
    </View>
  );
}

/** Every phone signed in to this account. Revoking one signs it out on the server. */
export function DevicesSection() {
  const styles = useStyles();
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
      message: "It gets signed out.",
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

  return (
    <View style={styles.block}>
      <Heading text="Devices" />
      {state.kind === "loading" && <Blank busy text="Loading devices" />}
      {state.kind === "error" && (
        <View style={styles.row}>
          <View style={styles.grow}>
            <Fault text={state.message} />
          </View>
          <Key glyph="sync" onPress={reload} a11y="Retry" />
        </View>
      )}
      {state.kind === "ready" &&
        state.devices.map((d) => {
          const current = d.current || d.id === app.session.deviceId;
          return (
            <Line
              key={d.id}
              glyph="phone"
              title={deviceName(d)}
              detail={current ? "This one" : deviceSubtitle(d, Date.now())}
              right={
                current ? null : (
                  <Key
                    glyph="out"
                    size={44}
                    tone="danger"
                    busy={revoking === d.id}
                    disabled={revoking !== null && revoking !== d.id}
                    a11y={`Revoke ${deviceName(d)}`}
                    onPress={() => void revoke(d)}
                  />
                )
              }
            />
          );
        })}
    </View>
  );
}

/** Signs out here. The server forgets this device; the workouts stay on the phone. */
export function SignOutSection({ pending }: { pending: number }) {
  const app = useAppStore();
  const mounted = useMounted();
  const [busy, setBusy] = useState(false);
  const host = serverHost(app.session.serverUrl);
  const username = app.session.user.username;

  const signOut = async () => {
    if (busy) return;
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
        message: `${offline ? "" : `${r.message} `}Sign out here anyway? The server keeps this device listed until you revoke it.`,
        confirm: "Sign out anyway",
        destructive: true,
      });
    });
    if (!done && mounted.current) setBusy(false);
  };

  return (
    <Hold
      glyph="out"
      label="Sign out"
      disabled={busy}
      onDone={() => void signOut()}
      ask={{
        title: "Sign out?",
        message: [
          "Workouts stay on this phone.",
          pending > 0
            ? `${plural(pending, "change")} still to sync, next time @${username} signs in.`
            : null,
        ]
          .filter(Boolean)
          .join(" "),
        confirm: "Sign out",
      }}
    />
  );
}

const useStyles = themedStyles((c) => ({
  block: { gap: 8 },
  grow: { flex: 1 },
  row: { flexDirection: "row", alignItems: "center", gap: 10 },
  title: { fontSize: 22, lineHeight: 25, fontWeight: "600" },
  muted: { fontSize: 17, lineHeight: 20, color: c.muted },
  code: { fontSize: 56, lineHeight: 60, fontWeight: "800" },
}));
