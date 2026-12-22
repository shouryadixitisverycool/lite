import { useRouter } from "expo-router";
import { useRef, useState } from "react";
import { Share, View } from "react-native";
import { type AppStore, useAppStore } from "@/data/app-store";
import { acceptInvite } from "@/friends/actions";
import { createFriendInvite, createServerInvite } from "@/friends/client";
import { parseFriendInviteInput } from "@/friends/invite-link";
import { expiresLabel } from "@/friends/logic";
import { Field } from "@/space/field";
import type { GlyphName } from "@/space/glyph";
import { Key } from "@/space/key";
import { Fault, Page } from "@/space/page";
import { useOnTop } from "@/space/use-on-top";
import { Haptic } from "@/ui/haptic";
import { Text, themedStyles } from "@/ui/theme";

/** Three doors: hand someone a link, hand someone new a code, or use one you got. */
export default function AddFriendScreen() {
  return (
    <Page title="Friends">
      <Accept />
      <Give
        glyph="link"
        title="Has lite"
        a11y="Create a friend invite link"
        create={async (app) => {
          const r = await createFriendInvite({ session: app.session });
          return r.ok
            ? {
                ok: true,
                shown: r.invite.url,
                message: `Add me as a friend on lite: ${r.invite.url}`,
                expiresAt: r.invite.expiresAt,
              }
            : r;
        }}
      />
      <Give
        glyph="plus"
        title="New here"
        a11y="Create a sign-up code"
        big
        create={async (app) => {
          const r = await createServerInvite({ session: app.session });
          return r.ok
            ? {
                ok: true,
                shown: r.code,
                message: `Join me on lite. Sign up on ${app.session.serverUrl} with the invite code ${r.code} and we'll be friends.`,
                expiresAt: r.expiresAt,
              }
            : r;
        }}
      />
    </Page>
  );
}

type Made =
  | { ok: true; shown: string; message: string; expiresAt: string }
  | { ok: false; message: string };

function Give({
  glyph,
  title,
  a11y,
  big = false,
  create,
}: {
  glyph: GlyphName;
  title: string;
  a11y: string;
  big?: boolean;
  create: (app: AppStore) => Promise<Made>;
}) {
  const styles = useStyles();
  const app = useAppStore();
  const [made, setMade] = useState<Made | "busy" | null>(null);
  const make = () => {
    if (made === "busy") return;
    setMade("busy");
    void create(app).then((r) => {
      if (r.ok) Haptic.land();
      else Haptic.wall();
      setMade(r);
    });
  };
  const ready = made !== "busy" && made?.ok ? made : null;
  return (
    <View style={styles.door}>
      <View style={styles.row}>
        <Text style={styles.title}>{title}</Text>
        {ready ? (
          <>
            <Key glyph="sync" size={48} onPress={make} a11y="Make a new one" />
            <Key
              glyph="share"
              tone="ink"
              size={48}
              a11y="Share"
              onPress={() =>
                void Share.share({ message: ready.message }).catch(() => {})
              }
            />
          </>
        ) : (
          <Key
            glyph={glyph}
            tone="ink"
            busy={made === "busy"}
            onPress={make}
            a11y={a11y}
          />
        )}
      </View>
      {ready && (
        <>
          <Text
            style={[styles.code, big && styles.big]}
            // A code split mid-group is hard to read out or type.
            numberOfLines={big ? 1 : 3}
            adjustsFontSizeToFit={big}
            selectable
          >
            {ready.shown}
          </Text>
          <Text style={styles.muted}>
            {[expiresLabel(ready.expiresAt, Date.now()), "Works once"]
              .filter(Boolean)
              .join("  ")}
          </Text>
        </>
      )}
      {made !== null && made !== "busy" && !made.ok && (
        <Fault text={made.message} />
      )}
    </View>
  );
}

function Accept() {
  const styles = useStyles();
  const app = useAppStore();
  const router = useRouter();
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // A ref, not the busy state: two submits in one frame both see busy false.
  const sending = useRef(false);
  // Leaving mid-request must not drag you to friends from wherever you went.
  const onTop = useOnTop();
  const accept = () => {
    // The keyboard's Go key calls this too, and it ignores the button's busy state.
    if (sending.current) return;
    const parsed = parseFriendInviteInput(input, app.session.serverUrl);
    if (!parsed.ok) {
      Haptic.wall();
      return setError(parsed.message);
    }
    sending.current = true;
    setBusy(true);
    void acceptInvite(app, parsed.token).then((r) => {
      sending.current = false;
      setBusy(false);
      if (!r.ok) {
        Haptic.wall();
        return setError(r.message);
      }
      if (!onTop()) return;
      Haptic.success();
      // To the people, where they now have a lane.
      router.dismissTo({
        pathname: "/",
        params: { at: "us", added: r.friend.displayName, n: Date.now() },
      });
    });
  };
  return (
    <View style={styles.row}>
      <View style={styles.grow}>
        <Field
          label="Invite link or code"
          value={input}
          onChangeText={(t) => {
            setInput(t);
            setError(null);
          }}
          autoCapitalize="none"
          returnKeyType="go"
          onSubmitEditing={accept}
          error={error}
        />
      </View>
      <Key
        glyph="check"
        tone="ink"
        busy={busy}
        disabled={input.trim() === ""}
        onPress={accept}
        a11y="Accept invite"
      />
    </View>
  );
}

const useStyles = themedStyles((c) => ({
  grow: { flex: 1 },
  row: { flexDirection: "row", alignItems: "center", gap: 10 },
  door: { gap: 8, paddingTop: 20 },
  title: { flex: 1, fontSize: 28, fontWeight: "800" },
  code: { fontSize: 21, lineHeight: 26, fontWeight: "600" },
  big: { fontSize: 56, lineHeight: 60, fontWeight: "800" },
  muted: { fontSize: 18, color: c.muted, fontWeight: "600" },
}));
