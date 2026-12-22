import {
  createLocalWriter,
  MAX_DISPLAY_NAME_LENGTH,
  type WeightUnit,
} from "@lite/core";
import { useEffect, useMemo, useState } from "react";
import {
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  useWindowDimensions,
  View,
} from "react-native";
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
import { Detents, Fault, Field, Pad } from "@/iron/kit";
import { PLATES } from "@/iron/load";
import { BAR_ROT } from "@/iron/loader";
import type { V3 } from "@/iron/math";
import type { NodeSpec } from "@/iron/stage";
import { useLooseStage } from "@/iron/use-stage";
import { confirmAction } from "@/settings/confirm";
import { Haptic } from "@/ui/haptic";
import { askNotificationPermission } from "@/ui/rest-notification";
import { Text, themedStyles } from "@/ui/theme";
import { createAccountSubmit } from "./account-submit";
import { Splash } from "./splash";

const device: DeviceInfo = {
  name:
    (Platform.constants as { Model?: string } | undefined)?.Model?.slice(
      0,
      64,
    ) || "Phone",
  platform:
    Platform.OS === "android" || Platform.OS === "ios" ? Platform.OS : "other",
};

type Step = "splash" | "account" | { profileFor: Session };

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
  const [step, setStep] = useState<Step | null>(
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
    signInAgain ? "Your sign-in expired. Workouts on this phone stay." : null,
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

  const { width, height } = useWindowDimensions();
  const { top, bottom } = useSafeAreaInsets();
  // The bar from the splash comes along, and every answer puts a plate on it.
  const filled = (
    creating
      ? [serverUrl, inviteCode, username, password]
      : [serverUrl, username, password]
  ).filter((v) => v.trim() !== "").length;
  const roomy = height - top - bottom >= 720;
  const nodes = useMemo((): NodeSpec[] => {
    if (!roomy) return [];
    const at: V3 = [width * 0.42, height - bottom - 236, 0];
    const size = 82;
    let x = 0;
    return [
      {
        id: "bar",
        model: { kind: "bar", label: "20" },
        pos: at,
        rot: BAR_ROT,
        size,
        heft: 0.4,
        from: { pos: [at[0], -300, 0] },
        exit: { pos: [width + 300, at[1], 0], fade: 0 },
        shadow: { y: at[1] + size * 1.35, w: size * 1.7 },
      },
      ...PLATES.kg.slice(1, 2 + filled).map((spec, i): NodeSpec => {
        const pos: V3 = [x + 0.012, 0, 0];
        x += spec.t + 0.012;
        return {
          id: `answer-${i}`,
          parent: "bar",
          model: { kind: "plate", spec },
          pos,
          heft: 0.5,
          from: { pos: [pos[0] + 2.6, 0, 0], fade: 0 },
          exit: { pos: [pos[0] + 2.6, 0, 0], fade: 0 },
          ...(i > 0 && { onSeat: () => Haptic.plateOn(0.4) }),
        };
      }),
    ];
  }, [roomy, width, height, bottom, filled]);
  useLooseStage(nodes);
  return (
    <KeyboardAvoidingView
      style={[styles.flex, { paddingTop: top }]}
      behavior="padding"
    >
      <ScrollView
        contentContainerStyle={styles.form}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
      >
        <Text style={styles.title} accessibilityRole="header">
          {creating ? "Join" : "Back again"}
        </Text>
        <Detents
          label="Account"
          value={creating ? "new" : "old"}
          onChange={(v) => setCreating(v === "new")}
          options={[
            { value: "new", label: "New" },
            { value: "old", label: "Sign in" },
          ]}
        />
        <Field
          label="Server"
          accessibilityLabel="Server URL"
          value={serverUrl}
          onChangeText={setServerUrl}
          keyboardType="url"
          autoCapitalize="none"
          autoCorrect={false}
        />
        {creating && (
          <Field
            label="Invite code"
            value={inviteCode}
            onChangeText={setInviteCode}
            autoCapitalize="none"
            autoCorrect={false}
          />
        )}
        <Field
          label="Username"
          value={username}
          onChangeText={setUsername}
          autoComplete="username"
          autoCapitalize="none"
          autoCorrect={false}
        />
        <Field
          label="Password"
          value={password}
          onChangeText={setPassword}
          secureTextEntry
          autoComplete={creating ? "new-password" : "current-password"}
          autoCapitalize="none"
          autoCorrect={false}
        />
        {error && <Fault>{error}</Fault>}
      </ScrollView>
      <View style={[styles.bar, { paddingBottom: 14 + bottom }]}>
        <Pad
          kind="iron"
          tall
          glyph="check"
          accessibilityLabel={creating ? "Create account" : "Sign in"}
          busy={busy}
          onPress={() => void submit()}
        />
      </View>
    </KeyboardAvoidingView>
  );
}

function confirmDataLoss(pending: number): Promise<boolean> {
  return confirmAction({
    title: "Switch accounts?",
    message: `${pending} ${pending === 1 ? "change hasn't" : "changes haven't"} synced and will be lost.`,
    confirm: "Sign in",
    destructive: true,
  });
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
    if (!displayName) return setError("Give yourself a name.");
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

  const { width } = useWindowDimensions();
  const { top, bottom } = useSafeAreaInsets();
  // Pick a unit and its big plate rolls in.
  const spec = PLATES[unit][unit === "kg" ? 1 : 0] as (typeof PLATES)["kg"][0];
  const nodes = useMemo(
    (): NodeSpec[] => [
      {
        id: `unit-${unit}`,
        model: { kind: "plate", spec },
        pos: [width / 2, top + 170, 0],
        rot: [0, -1.1, 0],
        size: 118,
        heft: 0.4,
        from: { pos: [width + 160, top + 170, 0], roll: 6 },
        exit: { pos: [-160, top + 170, 0], roll: -6, fade: 1 },
        shadow: { y: top + 296, w: 90 },
      },
    ],
    [unit, spec, width, top],
  );
  useLooseStage(nodes);
  return (
    <KeyboardAvoidingView
      style={[styles.flex, { paddingTop: top }]}
      behavior="padding"
    >
      <ScrollView
        contentContainerStyle={styles.form}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
      >
        <View style={styles.hero} pointerEvents="none" />
        <Detents
          label="Weights in"
          value={unit}
          onChange={setUnit}
          options={[
            { value: "kg", label: "kg" },
            { value: "lb", label: "lb" },
          ]}
        />
        <Field
          large
          label="Your name"
          accessibilityLabel="Name your friends see"
          value={name}
          onChangeText={setName}
          maxLength={MAX_DISPLAY_NAME_LENGTH}
          autoCapitalize="words"
        />
        {error && <Fault>{error}</Fault>}
      </ScrollView>
      <View style={[styles.bar, { paddingBottom: 14 + bottom }]}>
        <Pad
          kind="iron"
          tall
          glyph="check"
          accessibilityLabel="Done"
          busy={busy}
          onPress={() => void save()}
        />
      </View>
    </KeyboardAvoidingView>
  );
}

const useStyles = themedStyles(() => ({
  flex: { flex: 1 },
  form: { padding: 24, gap: 14 },
  title: { fontSize: 72, lineHeight: 74, fontWeight: "800" },
  hero: { height: 270 },
  bar: { paddingHorizontal: 14, paddingTop: 8 },
}));
