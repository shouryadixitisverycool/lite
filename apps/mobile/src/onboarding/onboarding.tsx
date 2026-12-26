import {
  createLocalWriter,
  MAX_DISPLAY_NAME_LENGTH,
  type WeightUnit,
} from "@lite/core";
import { type RefObject, useEffect, useRef, useState } from "react";
import {
  Alert,
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  type TextInputInstance,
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
  markInviteUsed,
  markProfilePending,
  markSplashSeen,
  saveSession,
  setLocalDataOwner,
  splashSeen,
  usedInvite,
} from "@/account/session-store";
import {
  countPendingChanges,
  type LocalDataOwner,
  readSyncedUserId,
  sameOwner,
  serverKey,
  wipeLocalData,
} from "@/data/account-switch";
import type { LocalDb } from "@/data/app-store";
import {
  type ParsedSignupInvite,
  parseSignupInvite,
  serverLabel,
  signupCode,
} from "@/friends/invite-link";
import { forgetBars } from "@/iron/gym";
import { Button } from "@/ui/button";
import { Chip } from "@/ui/chip";
import { askNotificationPermission } from "@/ui/rest-notification";
import { TextField } from "@/ui/text-field";
import { Text, themedStyles } from "@/ui/theme";
import { forgetExerciseRests } from "@/workout/rest-settings";
import { createAccountSubmit } from "./account-submit";
import { useOpenedInvite } from "./opened-invite";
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
  /** The server rejected the saved sign-in. "Sign in" gets a note. */
  signInAgain?: boolean;
  onDone: (session: Session) => void;
}) {
  const [step, setStep] = useState<Step | null>(
    resumeProfileFor ? { profileFor: resumeProfileFor } : null,
  );
  const [lastOwner, setLastOwner] = useState<LocalDataOwner | null>(null);
  useEffect(() => {
    if (resumeProfileFor) return;
    void Promise.all([
      signInAgain || splashSeen().catch(() => false),
      localDataOwner().catch(() => null),
    ]).then(([seen, owner]) => {
      setLastOwner(owner);
      setStep(seen ? "account" : "splash");
    });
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
        lastOwner={lastOwner}
        signInAgain={signInAgain}
        onSignedIn={(session, created) =>
          created ? setStep({ profileFor: session }) : onDone(session)
        }
      />
    );
  return <Profile local={local} session={step.profileFor} onDone={onDone} />;
}

/**
 * Making an account takes one invite, which names the server. Only a code on
 * its own needs the server typed in, and so does signing in.
 */
function Account({
  local,
  lastOwner,
  signInAgain,
  onSignedIn,
}: {
  local: LocalDb;
  /** Who was signed in here last. Fills in "Sign in", and never "Create your account". */
  lastOwner: LocalDataOwner | null;
  signInAgain: boolean;
  onSignedIn: (session: Session, created: boolean) => void;
}) {
  const styles = useStyles();
  const [creating, setCreating] = useState(!signInAgain && !lastOwner);
  // Null until you type.
  const [typedServer, setServerUrl] = useState<string | null>(null);
  const [inviteText, setInviteText] = useState("");
  const [typedUsername, setUsername] = useState<string | null>(null);
  const known = creating ? null : lastOwner;
  const serverUrl = typedServer ?? known?.serverUrl ?? "";
  const username = typedUsername ?? known?.username ?? "";
  const [password, setPassword] = useState("");
  const serverInput = useRef<TextInputInstance>(null);
  const usernameInput = useRef<TextInputInstance>(null);
  const passwordInput = useRef<TextInputInstance>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(
    signInAgain
      ? "Your sign-in expired. Sign in again to sync. Workouts on this phone stay."
      : null,
  );

  // useState keeps one submitter, and the session it registered, across renders.
  const [submitter] = useState(() =>
    createAccountSubmit(async (session, created) => {
      const owner = {
        userId: session.user.id,
        serverUrl: session.serverUrl,
        username: session.user.username,
      };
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
          await forgetExerciseRests();
          await forgetBars();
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

  const invite = parseSignupInvite(inviteText);
  const joining = creating && invite.kind === "invite" ? invite : null;
  // Asked for once there's a code without one. A server you typed stays in view.
  const asksServer =
    !creating ||
    (invite.kind === "code" && (inviteText.trim() !== "" || serverUrl !== ""));

  const linksOpened = useRef(0);
  const newestInvite = useRef(0);
  useOpenedInvite(!busy, async (opened) => {
    const link = ++linksOpened.current;
    if (opened.kind !== "invite") {
      if (opened.kind === "wrong") setError(opened.message);
      return;
    }
    // Android can hand over the link you signed up with again after you sign out.
    if ((await usedInvite().catch(() => null)) === opened.code) {
      if (link === linksOpened.current)
        setError("You already used this invite. Sign in instead.");
      return;
    }
    // Only a usable link takes the place of an open question.
    if (link < newestInvite.current) return;
    newestInvite.current = link;
    const use = () => {
      // Two links can leave two questions open. The newest link wins.
      if (link !== newestInvite.current) return;
      setInviteText(`${opened.serverOrigin}/join/${opened.code}`);
      setCreating(true);
      setError(null);
    };
    const same =
      invite.kind === "invite" &&
      invite.code === opened.code &&
      invite.serverOrigin === opened.serverOrigin;
    const started = inviteText.trim() || typedServer?.trim() || password;
    if (same || !(started || signInAgain)) return use();
    askToUseInvite(opened, signInAgain).then((yes) => yes && use());
  });

  const submit = async () => {
    if (creating && invite.kind === "wrong") return setError(invite.message);
    if (creating && !inviteText.trim())
      return setError("Paste your invite link or code.");
    setBusy(true);
    setError(null);
    // The server on screen, and only that one, gets the code and password.
    const server = joining?.serverOrigin ?? serverUrl;
    const inviteCode = joining?.code ?? inviteText;
    const params = {
      serverUrl: server,
      username: username.trim(),
      password,
      device,
    };
    const details = `${serverKey(server)} ${params.username}`;
    const result = await submitter(creating, details, () =>
      creating ? signUp({ ...params, inviteCode }) : signIn(params),
    );
    if (!result.ok) {
      setBusy(false);
      setError(result.message);
      return;
    }
    // A code typed on its own can also be in a link opened before.
    const used = creating ? signupCode(inviteCode) : null;
    if (used) await markInviteUsed(used).catch(() => {});
    onSignedIn(result.session, result.created);
  };

  return (
    <StepScreen
      title={creating ? "Create your account" : "Sign in"}
      error={error}
      footer={
        <>
          <Button
            label={creating ? "Create account" : "Sign in"}
            kind="primary"
            busy={busy}
            onPress={() => void submit()}
          />
          <Button
            label={creating ? "I have an account" : "Create an account"}
            kind="plain"
            disabled={busy}
            onPress={() => {
              setCreating(!creating);
              setError(null);
            }}
          />
        </>
      }
    >
      {joining ? (
        <View style={styles.joining}>
          <View style={styles.server}>
            <Text role="small">Joining</Text>
            <Text role="heading">{serverLabel(joining.serverOrigin)}</Text>
          </View>
          <Button
            label="Change"
            kind="plain"
            disabled={busy}
            accessibilityLabel="Change invite"
            onPress={() => {
              setInviteText("");
              setError(null);
            }}
          />
        </View>
      ) : (
        creating && (
          <Field
            label="Invite link or code"
            value={inviteText}
            onChangeText={(text) => {
              setInviteText(text);
              setError(null);
            }}
            next={asksServer ? serverInput : usernameInput}
          />
        )
      )}
      {asksServer && (
        <Field
          ref={serverInput}
          label="Server URL"
          value={serverUrl}
          onChangeText={setServerUrl}
          placeholder="https://lite.example.com"
          keyboardType="url"
          next={usernameInput}
        />
      )}
      <Field
        ref={usernameInput}
        label="Username"
        value={username}
        onChangeText={setUsername}
        autoComplete="username"
        next={passwordInput}
      />
      <Field
        ref={passwordInput}
        label="Password"
        value={password}
        onChangeText={setPassword}
        secureTextEntry
        autoComplete={creating ? "new-password" : "current-password"}
      />
    </StepScreen>
  );
}

/** Asks before a link you opened replaces what you've entered, or an expired sign-in. */
function askToUseInvite(
  invite: Extract<ParsedSignupInvite, { kind: "invite" }>,
  signInAgain: boolean,
): Promise<boolean> {
  const host = serverLabel(invite.serverOrigin);
  return new Promise((resolve) =>
    Alert.alert(
      `Create an account on ${host}?`,
      signInAgain
        ? "To get back to your workouts, sign in to the account you had."
        : "The link you opened replaces the server and invite you entered.",
      [
        { text: "Not now", style: "cancel", onPress: () => resolve(false) },
        { text: "Use link", onPress: () => resolve(true) },
      ],
      { cancelable: true, onDismiss: () => resolve(false) },
    ),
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
    <StepScreen
      title="About you"
      error={error}
      footer={
        <Button
          label="Done"
          kind="primary"
          busy={busy}
          onPress={() => void save()}
        />
      }
    >
      <Field
        label="Name your friends see"
        value={name}
        onChangeText={setName}
        maxLength={MAX_DISPLAY_NAME_LENGTH}
        autoCapitalize="words"
      />
      <View style={styles.field}>
        <Text role="small">Weights in</Text>
        <View style={styles.chips}>
          <Chip
            label="kg"
            selected={unit === "kg"}
            onPress={() => setUnit("kg")}
          />
          <Chip
            label="lb"
            selected={unit === "lb"}
            onPress={() => setUnit("lb")}
          />
        </View>
      </View>
    </StepScreen>
  );
}

/** One onboarding step: the title and fields scroll, and the error and the step's buttons stay pinned above the keyboard. */
function StepScreen({
  title,
  error,
  footer,
  children,
}: {
  title: string;
  error: string | null;
  footer: React.ReactNode;
  children: React.ReactNode;
}) {
  const styles = useStyles();
  return (
    <SafeAreaView style={styles.screen}>
      <KeyboardAvoidingView style={styles.screen} behavior="padding">
        <ScrollView
          contentContainerStyle={styles.form}
          keyboardShouldPersistTaps="handled"
        >
          <Text role="title" accessibilityRole="header">
            {title}
          </Text>
          {children}
        </ScrollView>
        <View style={styles.footer}>
          {error && (
            <Text
              role="small"
              style={styles.error}
              accessibilityLiveRegion="polite"
            >
              {error}
            </Text>
          )}
          {footer}
        </View>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

function Field({
  label,
  next,
  ...input
}: {
  label: string;
  /** The field the keyboard's next key goes to. */
  next?: RefObject<TextInputInstance | null>;
} & React.ComponentProps<typeof TextField>) {
  const styles = useStyles();
  return (
    <View style={styles.field}>
      <Text role="small">{label}</Text>
      <TextField
        accessibilityLabel={label}
        autoCapitalize="none"
        autoCorrect={false}
        {...(next && {
          returnKeyType: "next",
          submitBehavior: "submit",
          onSubmitEditing: () => next.current?.focus(),
        })}
        {...input}
      />
    </View>
  );
}

const useStyles = themedStyles((c) => ({
  screen: { flex: 1 },
  form: { padding: 16, paddingTop: 32, gap: 16 },
  field: { gap: 8 },
  joining: { flexDirection: "row", alignItems: "center", gap: 8 },
  server: { flex: 1, minWidth: 0 },
  chips: { flexDirection: "row", gap: 8 },
  error: { color: c.error, paddingBottom: 4 },
  footer: { paddingHorizontal: 16, paddingTop: 8, paddingBottom: 16, gap: 4 },
}));
