import { useRef, useState } from "react";
import { ActivityIndicator, View } from "react-native";
import type { AccountDevice } from "@/account/client";
import { useAppStore } from "@/data/app-store";
import { IconButton, Pad } from "@/iron/kit";
import { Line } from "@/iron/parts";
import { Text, themedStyles, useColors } from "@/ui/theme";
import { accountApi } from "./account-api";
import { confirmAction, notify } from "./confirm";
import { useDevices, useMounted } from "./hooks";
import { deviceSubtitle, plural, serverHost } from "./logic";

const deviceName = (d: AccountDevice) => d.name.trim() || "Unnamed device";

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
      message: "It stops syncing. Its workouts stay on it.",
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
    return (
      <View style={styles.wait} accessible accessibilityLabel="Loading devices">
        <ActivityIndicator color={c.text} />
      </View>
    );
  if (state.kind === "error")
    return (
      <Line
        glyph="unplug"
        label="Devices"
        detail={state.message}
        right={<Pad glyph="sync" accessibilityLabel="Retry" onPress={reload} />}
      />
    );
  return (
    <View>
      {state.devices.map((d) => {
        const current = d.current || d.id === app.session.deviceId;
        return (
          <Line
            key={d.id}
            glyph="phone"
            label={deviceName(d)}
            detail={current ? null : deviceSubtitle(d, Date.now())}
            right={
              current ? (
                <Text style={styles.here}>This one</Text>
              ) : (
                <IconButton
                  glyph="close"
                  tone="error"
                  label={`Revoke ${deviceName(d)}`}
                  disabled={revoking !== null}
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
  const confirming = useRef(false);
  const host = serverHost(app.session.serverUrl);

  const signOut = async () => {
    if (busy || confirming.current) return;
    confirming.current = true;
    const ok = await confirmAction({
      title: "Sign out?",
      message: `Workouts stay on this phone.${
        pending > 0 ? ` ${plural(pending, "change")} not synced yet.` : ""
      }`,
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
        message: `${offline ? "" : `${r.message} `}It stays in your device list until you revoke it.`,
        confirm: "Sign out anyway",
        destructive: true,
      });
    });
    if (!done && mounted.current) setBusy(false);
  };

  return (
    <Pad
      kind="danger"
      glyph="exit"
      label="Sign out"
      busy={busy}
      onPress={() => void signOut()}
    />
  );
}

const useStyles = themedStyles((c) => ({
  wait: { minHeight: 60, justifyContent: "center" },
  here: { fontSize: 18, color: c.muted },
}));
