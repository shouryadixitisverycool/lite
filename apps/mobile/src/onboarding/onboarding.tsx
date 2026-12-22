import {
  createLocalWriter,
  MAX_DISPLAY_NAME_LENGTH,
  type WeightUnit,
} from "@lite/core";
import { useEffect, useState } from "react";
import {
  ActivityIndicator,
  Platform,
  Pressable,
  ScrollView,
  TextInput,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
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
import { Alert } from "@/ui/alert";
import { askNotificationPermission } from "@/ui/rest-notification";
import { Text, themedStyles, useColors } from "@/ui/theme";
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
  const c = useColors();
  const [creating, setCreating] = useState(!signInAgain);
  const [serverUrl, setServerUrl] = useState("");
  const [inviteCode, setInviteCode] = useState("");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(
    signInAgain
      ? "Your sign-in expired. Sign in again to sync. Workouts on this phone stay."
      : null,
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

  return (
    <SafeAreaView style={styles.screen}>
      <ScrollView
        contentContainerStyle={styles.form}
        keyboardShouldPersistTaps="handled"
      >
        <Text style={styles.title} accessibilityRole="header">
          {creating ? "Create your account" : "Sign in"}
        </Text>
        <View style={styles.toggle}>
          <Choice
            label="Create account"
            selected={creating}
            onPress={() => setCreating(true)}
          />
          <Choice
            label="Sign in"
            selected={!creating}
            onPress={() => setCreating(false)}
          />
        </View>
        <Field
          label="Server URL"
          value={serverUrl}
          onChangeText={setServerUrl}
          placeholder="https://lite.example.com"
          keyboardType="url"
        />
        {creating && (
          <Field
            label="Invite code"
            value={inviteCode}
            onChangeText={setInviteCode}
          />
        )}
        <Field
          label="Username"
          value={username}
          onChangeText={setUsername}
          autoComplete="username"
        />
        <Field
          label="Password"
          value={password}
          onChangeText={setPassword}
          secureTextEntry
          autoComplete={creating ? "new-password" : "current-password"}
        />
        {error && (
          <Text style={styles.error} accessibilityLiveRegion="polite">
            {error}
          </Text>
        )}
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ disabled: busy, busy }}
          disabled={busy}
          onPress={() => void submit()}
          style={styles.button}
        >
          {busy ? (
            <ActivityIndicator color={c.onPrimary} />
          ) : (
            <Text style={styles.buttonText}>
              {creating ? "Create account" : "Sign in"}
            </Text>
          )}
        </Pressable>
      </ScrollView>
    </SafeAreaView>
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
    <SafeAreaView style={styles.screen}>
      <ScrollView
        contentContainerStyle={styles.form}
        keyboardShouldPersistTaps="handled"
      >
        <Text style={styles.title} accessibilityRole="header">
          About you
        </Text>
        <Field
          label="Name your friends see"
          value={name}
          onChangeText={setName}
          maxLength={MAX_DISPLAY_NAME_LENGTH}
          autoCapitalize="words"
        />
        <Text style={styles.label}>Weights in</Text>
        <View style={styles.toggle}>
          <Choice
            label="kg"
            selected={unit === "kg"}
            onPress={() => setUnit("kg")}
          />
          <Choice
            label="lb"
            selected={unit === "lb"}
            onPress={() => setUnit("lb")}
          />
        </View>
        {error && (
          <Text style={styles.error} accessibilityLiveRegion="polite">
            {error}
          </Text>
        )}
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ disabled: busy, busy }}
          disabled={busy}
          onPress={() => void save()}
          style={styles.button}
        >
          <Text style={styles.buttonText}>Done</Text>
        </Pressable>
      </ScrollView>
    </SafeAreaView>
  );
}

function Field({
  label,
  ...input
}: { label: string } & React.ComponentProps<typeof TextInput>) {
  const styles = useStyles();
  const c = useColors();
  return (
    <View>
      <Text style={styles.label}>{label}</Text>
      <TextInput
        accessibilityLabel={label}
        autoCapitalize="none"
        autoCorrect={false}
        style={styles.input}
        placeholderTextColor={c.muted}
        {...input}
      />
    </View>
  );
}

function Choice({
  label,
  selected,
  onPress,
}: {
  label: string;
  selected: boolean;
  onPress: () => void;
}) {
  const styles = useStyles();
  return (
    <Pressable
      accessibilityRole="radio"
      accessibilityState={{ selected }}
      onPress={onPress}
      style={[styles.choice, selected && styles.choiceSelected]}
    >
      <Text>{label}</Text>
    </Pressable>
  );
}

const useStyles = themedStyles((c) => ({
  screen: { flex: 1 },
  form: { padding: 24, gap: 16 },
  title: { fontSize: 28, fontWeight: "600" },
  label: { color: c.muted, marginBottom: 4 },
  input: {
    borderWidth: 1,
    borderColor: c.muted,
    borderRadius: 8,
    color: c.text,
    paddingHorizontal: 12,
    minHeight: 48,
    fontSize: 16,
  },
  toggle: { flexDirection: "row", gap: 8 },
  choice: {
    flex: 1,
    minHeight: 48,
    borderRadius: 24,
    borderWidth: 1,
    borderColor: c.muted,
    alignItems: "center",
    justifyContent: "center",
  },
  choiceSelected: { backgroundColor: c.secondary, borderColor: c.secondary },
  error: { color: c.error },
  button: {
    minHeight: 48,
    borderRadius: 24,
    backgroundColor: c.primary,
    alignItems: "center",
    justifyContent: "center",
  },
  buttonText: { color: c.onPrimary, fontSize: 16, fontWeight: "600" },
}));
