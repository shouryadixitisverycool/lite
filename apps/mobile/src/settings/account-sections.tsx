import { useRef, useState } from "react";
import { StyleSheet } from "react-native";
import type { AccountDevice } from "@/account/client";
import { useAppStore } from "@/data/app-store";
import { expiresLabel } from "@/friends/logic";
import { Bar, Key, Sheet, T, Wrong } from "@/ui/kit";
import { accountApi } from "./account-api";
import { Fact } from "./components";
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
  const [open, setOpen] = useState(false);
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
      `Join me on lite. Open the app, choose "I'm new" and enter the server ${serverUrl} with the invite code ${code}.`,
    ).then((r) => {
      if (!mounted.current) return;
      if (r === "copied") setCopied(true);
      if (r === "failed") notify("Couldn't share the code", code);
    });

  return (
    <>
      <Fact
        icon="server"
        title={host}
        sub={`@${user.username}`}
        spoken={`Server ${serverUrl}. Signed in as ${user.username}`}
      />
      <Fact
        icon="plus"
        title="Bring someone to this server"
        onPress={() => {
          setOpen(true);
          if (invite.kind === "idle") create();
        }}
      />
      <Sheet
        visible={open}
        onClose={() => setOpen(false)}
        title={`Join ${host}`}
      >
        {invite.kind === "ready" ? (
          <>
            <T
              as="huge"
              style={[
                styles.code,
                { fontSize: Math.min(60, 310 / invite.code.length) },
              ]}
              numberOfLines={1}
              adjustsFontSizeToFit
              selectable
              accessibilityLabel={`Invite code ${invite.code}`}
            >
              {invite.code}
            </T>
            <T tone="soft" style={styles.center}>
              {[expiresLabel(invite.expiresAt, Date.now()), "Works once"]
                .filter(Boolean)
                .join(". ")}
            </T>
            <Bar
              tall
              icon="share"
              label={shareLabel}
              onPress={() => share(invite.code)}
            />
            {copied && (
              <T style={styles.center} accessibilityLiveRegion="polite">
                Copied, with the server address.
              </T>
            )}
            <Bar tone="pad" icon="sync" label="New code" onPress={create} />
          </>
        ) : (
          <>
            {invite.kind === "error" && <Wrong>{invite.message}</Wrong>}
            <Bar
              tall
              icon="sync"
              label={invite.kind === "error" ? "Try again" : "Get a code"}
              busy={invite.kind === "busy"}
              onPress={create}
            />
          </>
        )}
      </Sheet>
    </>
  );
}

/** Every phone signed in to this account. Revoking one signs it out on the server. */
export function DevicesSection() {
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

  if (state.kind === "loading")
    return <Fact icon="phone" title="Devices" busy />;
  if (state.kind === "error")
    return (
      <Fact
        icon="phone"
        title="Devices"
        sub={state.message}
        hint="Tries again"
        onPress={reload}
        right={
          <T as="small" tone="soft">
            Retry
          </T>
        }
      />
    );
  return (
    <>
      {state.devices.map((d) => {
        const current = d.current || d.id === app.session.deviceId;
        return (
          <Fact
            key={d.id}
            icon="phone"
            title={deviceName(d)}
            sub={current ? "This device" : deviceSubtitle(d, Date.now())}
            right={
              current ? undefined : (
                <Key
                  icon="leave"
                  tone="bare"
                  busy={revoking === d.id}
                  disabled={revoking !== null && revoking !== d.id}
                  label={`Revoke ${deviceName(d)}`}
                  onPress={() => void revoke(d)}
                />
              )
            }
          />
        );
      })}
    </>
  );
}

/** Signs out here. The server forgets this device; the workouts stay on the phone. */
export function SignOutSection({ pending }: { pending: number }) {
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
    <Bar
      icon="leave"
      tone="danger"
      label="Sign out"
      busy={busy}
      onPress={() => void signOut()}
    />
  );
}

const styles = StyleSheet.create({
  code: { textAlign: "center", fontSize: 44, letterSpacing: 1 },
  center: { textAlign: "center" },
});
