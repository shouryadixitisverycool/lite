import { useLocalSearchParams, useRouter } from "expo-router";
import { useEffect, useMemo, useRef, useState } from "react";
import { StyleSheet, View } from "react-native";
import { useCrew } from "@/crew/crew-store";
import { Gone } from "@/crew/gone";
import { meeting, slap } from "@/crew/meet";
import { Place } from "@/crew/place";
import { useAppStore } from "@/data/app-store";
import { acceptInvite, serverHost } from "@/friends/actions";
import { parseInviteParams } from "@/friends/invite-link";
import type { CameraSpec, FigureSpec } from "@/stage/engine";
import { BodyTouch, stage } from "@/stage/stage";
import { Haptic } from "@/ui/haptic";
import { Bar, Key, T, Wrong } from "@/ui/kit";

const CAMERA: CameraSpec = {
  at: [0, 0.98, 0],
  height: 2.15,
  width: 1.9,
  pitch: 0.1,
};
const GHOST = "someone";
/** Long enough to see who it was before the crew comes back. */
const MEET_MS = 1300;

/**
 * Opens from a friend invite link, `lite://invite?server=<origin>&token=<token>`.
 * Expo Router maps the `invite` host to this route because app.json sets
 * `"scheme": "lite"`. Someone has a hand up; meet it and you're friends.
 */
export default function InviteScreen() {
  const app = useAppStore();
  const router = useRouter();
  const crew = useCrew();
  const { me } = crew;
  const params = useLocalSearchParams<{ server?: string; token?: string }>();
  const parsed = useMemo(
    () => parseInviteParams(params, app.session.serverUrl),
    [params, app.session.serverUrl],
  );
  const [busy, setBusy] = useState(false);
  // A ref, not the busy state: two taps in one frame both see busy false.
  const sending = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const [met, setMet] = useState<{
    userId: string;
    displayName: string;
  } | null>(null);
  // Leaving mid-request must not drag you home from wherever you went.
  const mounted = useRef(true);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const calledOff = useRef<(() => void) | null>(null);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (timer.current !== null) clearTimeout(timer.current);
      calledOff.current?.();
    };
  }, []);
  // dismissTo pops back to a crew already on the stack (or replaces this
  // screen), so a link opened over another one doesn't leave it underneath.
  const home = () => router.dismissTo("/");
  const accept = () => {
    if (!parsed.ok || sending.current) return;
    sending.current = true;
    setBusy(true);
    setError(null);
    void acceptInvite(app, parsed.token).then((r) => {
      if (!mounted.current) return;
      setBusy(false);
      if (!r.ok) {
        sending.current = false;
        Haptic.refuse();
        return setError(r.message);
      }
      setMet(r.friend);
      calledOff.current = slap(me.id, r.friend.userId, 200);
      timer.current = setTimeout(
        () =>
          router.dismissTo({
            pathname: "/",
            params: { added: r.friend.displayName },
          }),
        stage.calm ? 0 : MEET_MS,
      );
    });
  };
  const them = met ? crew.personOf(met.userId) : null;
  const figures = useMemo<FigureSpec[]>(() => {
    const [mine, other] = meeting(
      { person: me, heat: crew.heatOf(me.id) },
      { person: them ?? me, heat: them ? crew.heatOf(them.id) : [] },
    );
    if (!mine || !other) return [];
    return [mine, them ? other : { ...other, id: GHOST, ghost: true }];
  }, [crew.heatOf, me, them]);

  if (!parsed.ok)
    return (
      <Gone
        title={
          parsed.reason === "different_server"
            ? "Another server"
            : "Broken link"
        }
        message={
          parsed.reason === "different_server"
            ? `${parsed.message} You're on ${serverHost(app.session.serverUrl)}.`
            : parsed.message
        }
        action="Your crew"
        onBack={home}
      />
    );
  return (
    <Place
      person={them ?? me}
      figures={figures}
      camera={CAMERA}
      open={0.64}
      back={false}
      touch={
        <BodyTouch
          id={null}
          style={styles.fill}
          label="Someone with a hand up for you"
          onPerson={accept}
        />
      }
      dock={
        met ? undefined : (
          <>
            <Key
              icon="close"
              size={84}
              label="Not now"
              disabled={busy}
              onPress={home}
            />
            <View style={styles.fill}>
              <Bar
                tall
                icon="five"
                label="Friends"
                spoken="Accept the friend invite"
                haptic={null}
                busy={busy}
                onPress={accept}
              />
            </View>
          </>
        )
      }
    >
      <T
        as="big"
        numberOfLines={2}
        style={styles.center}
        accessibilityRole={met ? "alert" : "header"}
        accessibilityLabel={
          met ? `You and ${met.displayName} are friends now` : "Friend invite"
        }
      >
        {met ? met.displayName : "Friend invite"}
      </T>
      {!met && (
        <T tone="soft" style={styles.center}>
          You'll see each other's workouts.
        </T>
      )}
      {error && <Wrong>{error}</Wrong>}
    </Place>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  center: { textAlign: "center" },
});
