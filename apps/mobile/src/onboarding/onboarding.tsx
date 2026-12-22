import {
  createLocalWriter,
  MAX_DISPLAY_NAME_LENGTH,
  type WeightUnit,
} from "@lite/core";
import { type ReactNode, useEffect, useState } from "react";
import {
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  useWindowDimensions,
  View,
} from "react-native";
import Animated, {
  FadeInUp,
  FadeOutDown,
  ReduceMotion,
} from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
  type DeviceInfo,
  type Session,
  signIn,
  signUp,
} from "@/account/client";
import {
  clearProfilePending,
  localDataOwner,
  markProfilePending,
  markSplashSeen,
  saveSession,
  setLocalDataOwner,
  splashSeen,
} from "@/account/session-store";
import {
  countPendingChanges,
  readSyncedUserId,
  sameOwner,
  serverKey,
  wipeLocalData,
} from "@/data/account-switch";
import type { LocalDb } from "@/data/app-store";
import { Field } from "@/space/field";
import { Key } from "@/space/key";
import { GROUPS, HUES } from "@/space/muscles";
import { Fault } from "@/space/page";
import { Alert } from "@/ui/alert";
import { askNotificationPermission } from "@/ui/rest-notification";
import { themedStyles } from "@/ui/theme";
import { createAccountSubmit } from "./account-submit";
import { Splash, STACK } from "./splash";

const device: DeviceInfo = {
  name:
    (Platform.constants as { Model?: string } | undefined)?.Model?.slice(
      0,
      64,
    ) || "Phone",
  platform:
    Platform.OS === "android" || Platform.OS === "ios" ? Platform.OS : "other",
};

type Stage = "splash" | "account" | { profileFor: Session };

/**
 * First launch (docs/UI.md, "Onboarding"): the splash once, then the account,
 * then at most two profile questions. `resumeProfileFor` reopens those
 * questions for a new account whose answers never got saved.
 */
export function Onboarding({
  local,
  resumeProfileFor,
  signInAgain = false,
  onDone,
}: {
  local: LocalDb;
  resumeProfileFor?: Session | undefined;
  /** The server rejected the saved sign-in. Opens on "Sign in" with a note. */
  signInAgain?: boolean;
  onDone: (session: Session) => void;
}) {
  const [step, setStep] = useState<Stage | null>(
    resumeProfileFor
      ? { profileFor: resumeProfileFor }
      : signInAgain
        ? "account"
        : null,
  );
  useEffect(() => {
    if (resumeProfileFor || signInAgain) return;
    splashSeen().then(
      (seen) => setStep(seen ? "account" : "splash"),
      () => setStep("splash"),
    );
  }, [resumeProfileFor, signInAgain]);

  if (step === null) return null;
  if (step === "splash")
    return (
      <Splash
        onGetStarted={() => {
          void markSplashSeen().catch(() => {});
          askNotificationPermission();
          setStep("account");
        }}
      />
    );
  if (step === "account")
    return (
      <Account
        local={local}
        signInAgain={signInAgain}
        onSignedIn={(session, created) =>
          created ? setStep({ profileFor: session }) : onDone(session)
        }
      />
    );
  return <Profile local={local} session={step.profileFor} onDone={onDone} />;
}

// shortcut: joining takes a server invite code only. The friend invite deep link (lite://invite) comes later, once UI.md open question 1 is settled.
function Account({
  local,
  signInAgain,
  onSignedIn,
}: {
  local: LocalDb;
  signInAgain: boolean;
  onSignedIn: (session: Session, created: boolean) => void;
}) {
  const styles = useStyles();
  const [creating, setCreating] = useState(!signInAgain);
  const [serverUrl, setServerUrl] = useState("");
  const [inviteCode, setInviteCode] = useState("");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(
    signInAgain ? "Sign-in expired. Your workouts are still here." : null,
  );

  // useState keeps one submitter, and the session it registered, across renders.
  const [submitter] = useState(() =>
    createAccountSubmit(async (session, created) => {
      const owner = { userId: session.user.id, serverUrl: session.serverUrl };
      try {
        // lite.db holds one account. Another account or server wipes it first,
        // after a warning if changes haven't synced (sync-protocol.md).
        const recorded = await localDataOwner();
        const syncedAs = recorded
          ? null
          : await local.store.read(readSyncedUserId);
        const otherAccount = recorded
          ? !sameOwner(recorded, owner)
          : syncedAs !== null && syncedAs !== owner.userId;
        if (otherAccount) {
          const pending = await local.store.read(countPendingChanges);
          if (pending > 0 && !(await confirmDataLoss(pending)))
            return { ok: false, message: null };
          await wipeLocalData(local.store, local.db);
        }
        await setLocalDataOwner(owner);
      } catch {
        return {
          ok: false,
          message: "Couldn't switch accounts on this phone. Try again.",
        };
      }
      try {
        if (created) await markProfilePending(session.user.id);
        await saveSession(session);
      } catch {
        return {
          ok: false,
          message: "Couldn't save the sign-in on this phone. Try again.",
        };
      }
      return { ok: true };
    }),
  );

  const submit = async () => {
    setBusy(true);
    setError(null);
    const params = { serverUrl, username: username.trim(), password, device };
    const details = `${serverKey(serverUrl)} ${params.username}`;
    const result = await submitter(creating, details, () =>
      creating ? signUp({ ...params, inviteCode }) : signIn(params),
    );
    if (!result.ok) {
      setBusy(false);
      setError(result.message);
      return;
    }
    onSignedIn(result.session, result.created);
  };

  const filled = [
    serverUrl,
    ...(creating ? [inviteCode] : []),
    username,
    password,
  ].filter((v) => v.trim() !== "").length;

  return (
    <Step
      laid={filled}
      footer={
        <Key
          glyph="right"
          tone="ink"
          size={72}
          style={{ width: 140 }}
          busy={busy}
          onPress={() => void submit()}
          a11y={creating ? "Create account" : "Sign in"}
        />
      }
    >
      <View style={styles.keys} accessibilityRole="radiogroup">
        <Key
          wide
          label="New"
          a11y="New account"
          selected={creating}
          onPress={() => setCreating(true)}
        />
        <Key
          wide
          label="Sign in"
          a11y="I have an account"
          selected={!creating}
          onPress={() => setCreating(false)}
        />
      </View>
      <Field
        label="Server URL"
        placeholder="https://lite.example.com"
        value={serverUrl}
        onChangeText={setServerUrl}
        keyboardType="url"
        autoCapitalize="none"
      />
      {creating && (
        <Field
          label="Invite code"
          value={inviteCode}
          onChangeText={setInviteCode}
          autoCapitalize="none"
        />
      )}
      <Field
        label="Username"
        value={username}
        onChangeText={setUsername}
        autoComplete="username"
        autoCapitalize="none"
      />
      <Field
        label="Password"
        value={password}
        onChangeText={setPassword}
        secureTextEntry
        autoCapitalize="none"
        autoComplete={creating ? "new-password" : "current-password"}
        returnKeyType="go"
        onSubmitEditing={() => void submit()}
      />
      {error && <Fault text={error} />}
    </Step>
  );
}

function confirmDataLoss(pending: number): Promise<boolean> {
  return new Promise((resolve) =>
    Alert.alert(
      "Sign in to a different account?",
      `${pending} ${pending === 1 ? "change hasn't" : "changes haven't"} synced and will be lost.`,
      [
        { text: "Cancel", style: "cancel", onPress: () => resolve(false) },
        {
          text: "Sign in",
          style: "destructive",
          onPress: () => resolve(true),
        },
      ],
      { cancelable: true, onDismiss: () => resolve(false) },
    ),
  );
}

/** Two questions, written as a profile patch through the store and outbox like any local change. */
function Profile({
  local,
  session,
  onDone,
}: {
  local: LocalDb;
  session: Session;
  onDone: (session: Session) => void;
}) {
  const styles = useStyles();
  const [name, setName] = useState(session.user.username);
  const [unit, setUnit] = useState<WeightUnit>("kg");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const save = async () => {
    const displayName = name.trim();
    if (!displayName) return setError("Enter a name your friends will see.");
    const writer = createLocalWriter({
      ownerId: session.user.id,
      generateId: local.newId,
    });
    setBusy(true);
    try {
      await local.store.transaction((tx) =>
        writer.patchProfile(tx, { displayName, weightUnit: unit }),
      );
    } catch {
      setBusy(false);
      return setError("Couldn't save. Try again.");
    }
    // The profile row is saved, so a failure here only asks the questions once more.
    await clearProfilePending().catch(() => {});
    onDone(session);
  };

  return (
    <Step
      laid={name.trim() ? 5 : 4}
      footer={
        <Key
          glyph="check"
          tone="ink"
          size={72}
          style={{ width: 140 }}
          busy={busy}
          onPress={() => void save()}
          a11y="Done"
        />
      }
    >
      <Field
        label="Name your friends see"
        placeholder="Name"
        size={44}
        value={name}
        onChangeText={setName}
        maxLength={MAX_DISPLAY_NAME_LENGTH}
        autoCapitalize="words"
      />
      <View style={styles.keys} accessibilityLabel="Weights in">
        {(["kg", "lb"] as const).map((u) => (
          <Key
            key={u}
            wide
            size={84}
            label={u}
            a11y={u === "kg" ? "Kilograms" : "Pounds"}
            selected={unit === u}
            onPress={() => setUnit(u)}
          />
        ))}
      </View>
      {error && <Fault text={error} />}
    </Step>
  );
}

const SLAB = 34;
const FOOTER = 72 + 24 + 28;

/**
 * A page of questions standing on the ground. Each answer lays a block, so the
 * splash's tower goes up again as you fill it in. The blocks stay away while
 * the keyboard leaves them no room.
 */
function Step({
  children,
  footer,
  laid,
}: {
  children: ReactNode;
  footer: ReactNode;
  laid: number;
}) {
  const styles = useStyles();
  const { width } = useWindowDimensions();
  const { top, bottom } = useSafeAreaInsets();
  const [room, setRoom] = useState(0);
  const [form, setForm] = useState(0);
  const fits = room - form >= STACK.length * SLAB;
  return (
    <KeyboardAvoidingView style={styles.screen} behavior="padding">
      <View
        style={styles.grow}
        onLayout={(e) => setRoom(e.nativeEvent.layout.height)}
      >
        <ScrollView keyboardShouldPersistTaps="handled">
          <View
            style={[styles.form, { paddingTop: top + 48 }]}
            onLayout={(e) => setForm(e.nativeEvent.layout.height)}
          >
            {children}
          </View>
        </ScrollView>
        {fits && (
          <View
            style={styles.tower}
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
          >
            {STACK.slice(0, laid).map((w, i) => {
              const hue = HUES[GROUPS[i] ?? "other"];
              return (
                <Animated.View
                  // biome-ignore lint/suspicious/noArrayIndexKey: a fixed stack
                  key={i}
                  entering={FadeInUp.springify()
                    .damping(15)
                    .stiffness(210)
                    .reduceMotion(ReduceMotion.System)}
                  exiting={FadeOutDown.duration(160).reduceMotion(
                    ReduceMotion.System,
                  )}
                  style={{
                    width: width * w,
                    height: SLAB,
                    backgroundColor: hue.front,
                    borderTopWidth: 6,
                    borderTopColor: hue.top,
                  }}
                />
              );
            })}
          </View>
        )}
      </View>
      <View
        style={[
          styles.footer,
          { height: FOOTER + bottom, paddingBottom: bottom + 24 },
        ]}
      >
        {footer}
      </View>
    </KeyboardAvoidingView>
  );
}

const useStyles = themedStyles((c) => ({
  screen: { flex: 1, backgroundColor: c.background },
  grow: { flex: 1 },
  form: { paddingHorizontal: 24, gap: 26, paddingBottom: 24 },
  // The bottom block sinks a little into the ground, as on the splash.
  tower: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: -8,
    flexDirection: "column-reverse",
    alignItems: "center",
    pointerEvents: "none",
  },
  keys: { flexDirection: "row", gap: 10 },
  footer: {
    alignItems: "center",
    justifyContent: "flex-end",
    backgroundColor: c.floor,
    zIndex: -1,
  },
}));
