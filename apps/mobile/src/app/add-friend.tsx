import { useRouter } from "expo-router";
import { useEffect, useMemo, useRef, useState } from "react";
import { Share, StyleSheet, View } from "react-native";
import { useCrew } from "@/crew/crew-store";
import { meeting, slap } from "@/crew/meet";
import { Place } from "@/crew/place";
import { useAppStore } from "@/data/app-store";
import { acceptInvite, serverHost } from "@/friends/actions";
import { createFriendInvite, createServerInvite } from "@/friends/client";
import { parseFriendInviteInput } from "@/friends/invite-link";
import { expiresLabel } from "@/friends/logic";
import type { CameraSpec, FigureSpec } from "@/stage/engine";
import { BodyTouch } from "@/stage/stage";
import { Haptic } from "@/ui/haptic";
import { Bar, Field, Key, Pick, T, Wrong } from "@/ui/kit";

/** Someone with an account here gets a link. Someone without one gets a sign-up code. */
type Who = "here" | "new";
type Made =
  | { kind: "idle" }
  | { kind: "busy" }
  | { kind: "error"; message: string }
  | { kind: "ready"; text: string; expiresAt: string };

const CAMERA: CameraSpec = {
  at: [0, 0.9, 0],
  height: 2.4,
  width: 1.9,
  pitch: 0.1,
};
const GHOST = "someone";

/** You with a hand up, and an empty spot across from you. */
export default function AddFriendScreen() {
  const app = useAppStore();
  const router = useRouter();
  const crew = useCrew();
  const { me } = crew;
  const [who, setWho] = useState<Who>("here");
  const [made, setMade] = useState<Record<Who, Made>>({
    here: { kind: "idle" },
    new: { kind: "idle" },
  });
  const [input, setInput] = useState("");
  const [accepting, setAccepting] = useState(false);
  const [wrong, setWrong] = useState<string | null>(null);
  const [met, setMet] = useState<{
    userId: string;
    displayName: string;
  } | null>(null);
  // A ref, not the busy state: two submits in one frame both see busy false.
  const sending = useRef(false);
  const mounted = useRef(true);
  const calledOff = useRef<(() => void) | null>(null);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      calledOff.current?.();
    };
  }, []);

  const share = (text: string, w: Who) =>
    void Share.share(
      w === "here"
        ? { message: `Add me as a friend on lite: ${text}`, url: text }
        : {
            message: `Join me on lite. Sign up on ${app.session.serverUrl} with the invite code ${text} and we'll be friends.`,
          },
    ).catch(() => {});
  /** Makes an invite and hands it straight to the share sheet. */
  const make = async (w: Who) => {
    if (made[w].kind === "busy") return;
    const put = (m: Made) =>
      mounted.current && setMade((all) => ({ ...all, [w]: m }));
    put({ kind: "busy" });
    const { session } = app;
    const r =
      w === "here"
        ? await createFriendInvite({ session })
        : await createServerInvite({ session });
    if (!r.ok) {
      Haptic.refuse();
      return put({ kind: "error", message: r.message });
    }
    const [text, expiresAt] =
      "invite" in r
        ? [r.invite.url, r.invite.expiresAt]
        : [r.code, r.expiresAt];
    put({ kind: "ready", text, expiresAt });
    if (!mounted.current) return;
    Haptic.confirm();
    share(text, w);
  };
  const accept = () => {
    // The keyboard's Go key calls this too, and it ignores the button's busy state.
    if (sending.current) return;
    const parsed = parseFriendInviteInput(input, app.session.serverUrl);
    if (!parsed.ok) {
      Haptic.refuse();
      return setWrong(parsed.message);
    }
    sending.current = true;
    setAccepting(true);
    void acceptInvite(app, parsed.token).then((r) => {
      sending.current = false;
      if (!mounted.current) return;
      setAccepting(false);
      if (!r.ok) {
        Haptic.refuse();
        return setWrong(r.message);
      }
      setInput("");
      setMet(r.friend);
      calledOff.current = slap(me.id, r.friend.userId, 420);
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
  const now = made[who];
  const go = () =>
    now.kind === "ready" ? share(now.text, who) : void make(who);

  if (met)
    return (
      <Place
        person={them}
        figures={figures}
        camera={CAMERA}
        open={0.6}
        dock={
          <View style={styles.fill}>
            <Bar
              icon="check"
              label="Done"
              onPress={() => router.dismissTo("/")}
            />
          </View>
        }
      >
        <T
          as="huge"
          numberOfLines={2}
          style={styles.met}
          accessibilityRole="alert"
          accessibilityLabel={`You and ${met.displayName} are friends now`}
        >
          {met.displayName}
        </T>
      </Place>
    );
  return (
    <Place
      person={me}
      figures={figures}
      camera={CAMERA}
      open={0.46}
      touch={
        <BodyTouch
          id={null}
          style={styles.fill}
          label="You, and an empty spot for a friend"
          onPerson={(id) => {
            if (id !== GHOST) return;
            Haptic.touch();
            go();
          }}
        />
      }
    >
      <Pick
        label="Who it's for"
        value={who}
        onChange={setWho}
        options={[
          {
            value: "here",
            label: "Already here",
            spoken: `Already on ${serverHost(app.session.serverUrl)}`,
          },
          {
            value: "new",
            label: "New to lite",
            spoken:
              "New to lite. They sign up with a code and become your friend",
          },
        ]}
      />
      {now.kind === "ready" && (
        <View style={styles.made}>
          <T
            as={who === "new" ? "big" : "num"}
            selectable
            numberOfLines={who === "new" ? 1 : 2}
            adjustsFontSizeToFit={who === "new"}
            style={[
              styles.code,
              who === "here" && { fontSize: 15, lineHeight: 20 },
            ]}
            accessibilityLabel={
              who === "new"
                ? `Sign-up code ${now.text}`
                : `Invite link ${now.text}`
            }
          >
            {now.text}
          </T>
          <T as="small" tone="soft">
            {["Works once", expiresLabel(now.expiresAt, Date.now())]
              .filter(Boolean)
              .join(". ")}
          </T>
        </View>
      )}
      <View style={styles.row}>
        <View style={styles.fill}>
          <Bar
            tall
            icon="share"
            label={who === "here" ? "Link" : "Code"}
            spoken={
              now.kind === "ready"
                ? `Share the ${who === "here" ? "link" : "code"}`
                : who === "here"
                  ? "Make an invite link and share it"
                  : "Make a sign-up code and share it"
            }
            haptic={null}
            busy={now.kind === "busy"}
            onPress={go}
          />
        </View>
        {now.kind === "ready" && (
          <Key
            icon="sync"
            size={84}
            label={who === "here" ? "New link" : "New code"}
            onPress={() => void make(who)}
          />
        )}
      </View>
      {now.kind === "error" && <Wrong>{now.message}</Wrong>}
      <View style={styles.gap} />
      <Field
        label="Paste an invite"
        accessibilityLabel="Invite link or code a friend sent you"
        icon="link"
        value={input}
        onChangeText={(t) => {
          setInput(t);
          setWrong(null);
        }}
        error={wrong}
        autoCapitalize="none"
        autoCorrect={false}
        returnKeyType="go"
        onSubmitEditing={accept}
        right={
          input.trim() !== "" ? (
            <Key
              icon="five"
              size={48}
              tone="solid"
              label="Accept the invite"
              haptic={null}
              busy={accepting}
              onPress={accept}
            />
          ) : null
        }
      />
    </Place>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  row: { flexDirection: "row", gap: 10 },
  made: { gap: 4, alignItems: "center" },
  code: { textAlign: "center" },
  met: { textAlign: "center", fontSize: 44, lineHeight: 50 },
  gap: { height: 6 },
});
