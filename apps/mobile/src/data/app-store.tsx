import {
  createLocalWriter,
  type LocalWriter,
  readSyncCounts,
  type SqlDatabase,
  type SqliteSyncStore,
  type SyncBlockState,
  type Uuid,
  type WeightUnit,
} from "@lite/core";
import { usePathname } from "expo-router";
import {
  createContext,
  type ReactNode,
  use,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Alert, AppState, ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { type Session, setPushToken } from "@/account/client";
import {
  clearSession,
  loadSession,
  localDataOwner,
  profilePendingFor,
  setLocalDataOwner,
  usedInvite,
} from "@/account/session-store";
import { DEMO } from "@/demo";
import { type ParsedSignupInvite, serverLabel } from "@/friends/invite-link";
import { keepUnposted, loadUnposted } from "@/friends/unposted";
import { loadLeftOut } from "@/inbox/listed";
import { forgetBars, loadGym } from "@/iron/gym";
import { Onboarding } from "@/onboarding/onboarding";
import { useOpenedInvite } from "@/onboarding/opened-invite";
import { PushNative } from "@/push/native";
import {
  createPushRegistration,
  type PushRegistration,
} from "@/push/registration";
import { usePushRegistration } from "@/push/use-registration";
import { accountApi } from "@/settings/account-api";
import { phoneNetwork } from "@/sync/network";
import {
  cycleChangedRows,
  type SyncLoop,
  startSync,
  updateBanner,
} from "@/sync/sync-loop";
import { useAppearance } from "@/ui/appearance";
import { ConfirmHost } from "@/ui/confirm-sheet";
import { NavigationBar } from "@/ui/navigation-bar";
import { hideRestNotifications } from "@/ui/rest-notification";
import { tabForPath } from "@/ui/tab-paths";
import { Text, themedStyles, useColors } from "@/ui/theme";
import { forgetExerciseRests } from "@/workout/rest-settings";
import { NO_RESTS, saveLastLog, saveRests } from "@/workout/saved-rest";
import { saveStopwatch } from "@/workout/saved-stopwatch";
import { createSetActions, type SetActions } from "@/workout/set-actions";
import { loadZen } from "@/workout/zen-store";
import { sameOwner } from "./account-switch";
import { createLiveSocket } from "./live-socket";
import { openLocalDb } from "./local-db";
import { bootstrapWebPreview } from "./preview-bootstrap";
import { readWeightUnit } from "./profile";
import { reownLocalRows } from "./reown";

/** The local database, open before anyone signs in. */
export interface LocalDb {
  store: SqliteSyncStore;
  db: SqlDatabase;
  newId(): Uuid;
}

export interface AppStore extends LocalDb {
  session: Session;
  writer: LocalWriter;
  actions: SetActions;
  ownerId: Uuid;
  /** The profile's unit for showing and entering weights. Weights stay grams in the store. */
  weightUnit: WeightUnit;
  sync: SyncLoop;
  /** Keeps this phone's push token registered with the server. */
  push: PushRegistration;
  /**
   * Signs out on purpose. Runs `revoke` (the server sign-out, which may ask the
   * user), then stops sync, forgets the session and shows onboarding. While
   * `revoke` runs, the server closing this token isn't taken for an expired
   * sign-in. Resolves false, still signed in, when `revoke` says to stay.
   * lite.db and the outbox stay.
   */
  signOut(revoke?: () => Promise<boolean>): Promise<boolean>;
  /** Re-reads the profile after a local profile write, so `weightUnit` follows it. */
  refreshProfile(): Promise<void>;
}

interface AppStoreHooks {
  signOut(
    app: Pick<AppStore, "sync" | "push">,
    revoke?: () => Promise<boolean>,
  ): Promise<boolean>;
  refreshProfile(): Promise<void>;
}

async function openAppStore(
  local: LocalDb,
  session: Session,
  hooks: AppStoreHooks,
  createPreviewSync?: () => SyncLoop,
): Promise<AppStore> {
  const ownerId = session.user.id;
  if (!createPreviewSync) {
    // Installs signed in before the owner or its username was recorded get it
    // now, so a later sign-in to another account knows to wipe.
    const owner = {
      userId: ownerId,
      serverUrl: session.serverUrl,
      username: session.user.username,
    };
    const recorded = await localDataOwner().catch(() => null);
    if (!recorded || (!recorded.username && sameOwner(recorded, owner)))
      await setLocalDataOwner(owner).catch(() => {});
    // Every launch, so rows from a build before sign-in move over even if the app died mid sign-in.
    await reownLocalRows(local.store, local.db, ownerId);
  }
  const writer = createLocalWriter({ ownerId, generateId: local.newId });
  const weightUnit = await local.store.read((db) =>
    readWeightUnit(db, ownerId),
  );
  await loadUnposted(ownerId);
  await loadGym();
  await loadZen();
  await loadLeftOut();
  const sync = createPreviewSync
    ? createPreviewSync()
    : startSync({
        session,
        store: local.store,
        generateId: local.newId,
        createSocket: createLiveSocket,
        network: phoneNetwork,
        readCounts: () => local.store.read(readSyncCounts),
        onCommentNotPosted: ({ workoutId, text }) =>
          keepUnposted({ id: local.newId(), workoutId, text }),
      });
  const auth = { serverUrl: session.serverUrl, token: session.token };
  const push = createPushRegistration({
    native: PushNative,
    deviceId: session.deviceId,
    getSettings: () => accountApi(session).getPushSettings(),
    sendToken: (pushToken) => setPushToken({ ...auth, pushToken }),
  });
  return {
    ...local,
    session,
    writer,
    actions: createSetActions({ writer, db: local.db }),
    ownerId,
    weightUnit,
    sync,
    push,
    signOut: (revoke) => hooks.signOut({ sync, push }, revoke),
    refreshProfile: hooks.refreshProfile,
  };
}

const AppStoreContext = createContext<AppStore | null>(null);
const BannerShown = createContext(false);

/** True while the sync banner sits under the screens, where it carries the bottom inset for anything floating over them. */
export const useBannerShown = () => use(BannerShown);

/**
 * Opens the local database and the saved session at launch. With no session it
 * shows onboarding; otherwise it renders the app once the store is ready.
 */
export function AppStoreProvider({
  children,
  footer,
}: {
  children: ReactNode;
  /** Bottom chrome under the sync banner, like the tab bar. Hidden with the rest until signed in. */
  footer?: ReactNode;
}) {
  const [local, setLocal] = useState<LocalDb | null>(null);
  const [session, setSession] = useState<Session | null | undefined>(undefined);
  const [previewSync, setPreviewSync] = useState<(() => SyncLoop) | undefined>(
    undefined,
  );
  // A new account that closed on "About you" goes back there before the app opens.
  const [resumeProfile, setResumeProfile] = useState(false);
  // The server rejected the token (401, or live closed with 4401).
  const [signedOut, setSignedOut] = useState(false);
  const [app, setApp] = useState<AppStore | null>(null);
  const [failed, setFailed] = useState(false);
  // A pull can bring a unit set on another phone, e.g. on the first sign-in here.
  const [pulledUnit, setPulledUnit] = useState<{
    app: AppStore;
    unit: WeightUnit;
  } | null>(null);
  // Sync stopped until one side updates; logging carries on.
  const [banner, setBanner] = useState<{ app: AppStore; text: string } | null>(
    null,
  );
  useEffect(() => {
    let active = true;
    // Start session reads in parallel with opening SQLite so native cold start
    // never pays for migrations and Keystore/Keychain IPC back to back.
    Promise.all([
      openLocalDb(),
      loadSession(),
      profilePendingFor().catch(() => null),
    ])
      .then(async ([l, s, pendingFor]) => {
        const preview = await bootstrapWebPreview(l);
        if (preview) {
          return {
            l,
            s: preview.session as Session | null,
            pendingFor: null as string | null,
            createSync: preview.createSyncLoop,
          };
        }
        return { l, s, pendingFor, createSync: undefined };
      })
      .then(
        ({ l, s, pendingFor, createSync }) => {
          if (!active) return;
          // Signed out, or the keystore couldn't read the session. Push keeps
          // its own copy, so without this the last account's alerts go on.
          if (!s) void PushNative.forgetSaved();
          setLocal(l);
          setSession(s);
          setPreviewSync(() => createSync);
          setResumeProfile(s !== null && pendingFor === s.user.id);
        },
        (e: unknown) => {
          if (!active) return;
          console.warn("Couldn't open the database", e);
          setFailed(true);
        },
      );
    return () => {
      active = false;
    };
  }, []);
  // True once someone signs out on purpose. An expired sign-in keeps their bars.
  const leftOnPurpose = useRef(false);
  // Nobody is signed in, so no rest is left to alert for and no set to time.
  useEffect(() => {
    if (session !== null) return;
    hideRestNotifications();
    saveRests(NO_RESTS).catch(() => {});
    saveLastLog(null).catch(() => {});
    saveStopwatch(null).catch(() => {});
    // After the workout has closed, which can still save the bar of its last set.
    if (leftOnPurpose.current) forgetBars().catch(() => {});
    leftOnPurpose.current = false;
  }, [session]);
  // Set by the effect below once the store is open.
  const refreshUnit = useRef(async () => {});
  const signInAgainRef = useRef(() => {});
  // True while AppStore.signOut waits on the server, which revokes the token.
  const signingOut = useRef(false);
  useEffect(() => {
    if (!local || !session || resumeProfile) return;
    const hooks: AppStoreHooks = {
      signOut: async ({ sync, push }, revoke) => {
        signingOut.current = true;
        const go = !revoke || (await revoke().catch(() => false));
        if (!go) {
          signingOut.current = false;
          // A refusal that arrived meanwhile still counts.
          if (sync.engine.getState().block?.kind === "unauthorized")
            signInAgainRef.current();
          return false;
        }
        sync.stop();
        // Not awaited: offline, dropping the token can take a while.
        void push.signOut();
        signingOut.current = false;
        await clearSession().catch(() => {});
        leftOnPurpose.current = true;
        setApp(null);
        setSession(null);
        // Only here: an expired sign-in keeps them. Last, so it goes behind every save of this account.
        forgetExerciseRests().catch(() => {});
        return true;
      },
      refreshProfile: () => refreshUnit.current(),
    };
    let active = true;
    openAppStore(local, session, hooks, previewSync).then(
      (opened) => {
        if (active) setApp(opened);
        // Nothing else will stop it: the effect below only sees a store that was set.
        else opened.sync.stop();
      },
      (e: unknown) => {
        if (!active) return;
        console.warn("Couldn't set up the local data", e);
        setFailed(true);
      },
    );
    return () => {
      active = false;
    };
  }, [local, session, resumeProfile, previewSync]);
  useEffect(() => {
    if (!app) return;
    // The store can finish opening after the user has already left the app.
    if (AppState.currentState !== "active") app.sync.setForeground(false);
    const sub = AppState.addEventListener("change", (s) =>
      app.sync.setForeground(s === "active"),
    );
    signingOut.current = false;
    const readUnit = () =>
      app.store
        .read((db) => readWeightUnit(db, app.ownerId))
        .then((unit) =>
          setPulledUnit((p) => {
            const current = p?.app === app ? p.unit : app.weightUnit;
            return unit === current ? p : { app, unit };
          }),
        )
        .catch(() => {});
    refreshUnit.current = readUnit;
    // Sync has stopped for good on this token. Drop it and ask for a new
    // sign-in. Local rows and the outbox stay, and the same account keeps
    // them; they push once it signs in again.
    const signInAgain = () => {
      void app.push.signOut();
      void clearSession().catch(() => {});
      setSignedOut(true);
      setApp(null);
      setSession(null);
    };
    signInAgainRef.current = signInAgain;
    const onBlock = (block: SyncBlockState) => {
      if (block.kind === "unauthorized")
        return signingOut.current ? undefined : signInAgain();
      const text = updateBanner(block);
      if (text) setBanner({ app, text });
    };
    const unsubscribe = app.sync.engine.subscribe((e) => {
      if (cycleChangedRows(e)) void readUnit();
      if (e.type === "blocked") onBlock(e.block);
      if (e.type === "unblocked") setBanner(null);
    });
    // The first cycle starts with the store and can finish, or be refused,
    // before this effect subscribes, so check both once now as well.
    void readUnit();
    const block = app.sync.engine.getState().block;
    if (block) onBlock(block);
    return () => {
      sub.remove();
      unsubscribe();
      app.sync.stop();
    };
  }, [app]);
  usePushRegistration(app);
  useOpenedInvite(app !== null, (invite) => {
    if (app) void explainSignupLink(app.session, invite);
  });
  // Same object unless the unit changed, so a cycle doesn't re-render every screen.
  const value = useMemo(
    () =>
      app && pulledUnit?.app === app && pulledUnit.unit !== app.weightUnit
        ? { ...app, weightUnit: pulledUnit.unit }
        : app,
    [app, pulledUnit],
  );
  if (failed) return <OpenFailed />;
  if (!local || session === undefined) return null;
  if (DEMO && !session) return null; // It has no sign-in.
  if (!session || resumeProfile)
    return (
      <>
        <Onboarding
          local={local}
          resumeProfileFor={resumeProfile && session ? session : undefined}
          signInAgain={signedOut}
          onDone={(s) => {
            setSignedOut(false);
            setResumeProfile(false);
            setSession(s);
          }}
        />
        <ConfirmHost />
      </>
    );
  if (!value) return null;
  return (
    <AppStoreContext value={value}>
      <BannerShown value={banner?.app === app}>{children}</BannerShown>
      {banner?.app === app && <SyncBanner text={banner.text} />}
      {footer}
      <AppQuestions />
    </AppStoreContext>
  );
}

/** Its own component, so a new path re-renders only this. */
const AppQuestions = () => <ConfirmHost screen={usePathname()} />;

/** A sign-up link opened while signed in. It changes nothing here. */
async function explainSignupLink(session: Session, invite: ParsedSignupInvite) {
  if (invite.kind !== "invite")
    return Alert.alert(
      "This link doesn't work",
      invite.kind === "wrong" ? invite.message : undefined,
    );
  if ((await usedInvite().catch(() => null)) === invite.code) return;
  Alert.alert(
    "You already have an account",
    `You're signed in to ${serverLabel(session.serverUrl)} as @${session.user.username}. This link makes a new account on ${serverLabel(invite.serverOrigin)}. To use it, sign out first.`,
  );
}

/** The local database couldn't be opened, so there is nothing else to show. */
function OpenFailed() {
  const styles = useStyles();
  const { top, bottom } = useSafeAreaInsets();
  return (
    <ScrollView
      contentContainerStyle={[
        styles.failed,
        { paddingTop: 24 + top, paddingBottom: 24 + bottom },
      ]}
    >
      <Text role="title" accessibilityRole="header">
        lite couldn't open your workouts
      </Text>
      <Text>
        Close lite and open it again. If that doesn't help, update lite and make
        sure your phone has free space.
      </Text>
      <Text>
        Don't clear lite's data or uninstall it. That deletes any workouts that
        haven't synced.
      </Text>
    </ScrollView>
  );
}

function SyncBanner({ text }: { text: string }) {
  const c = useColors();
  const styles = useStyles();
  const insets = useSafeAreaInsets();
  // Above the docked tab bar, that bar keeps clear of the home indicator instead.
  const { nav } = useAppearance();
  const docked = tabForPath(usePathname()) !== null && nav === "material";
  const bottom = docked ? 0 : insets.bottom;
  return (
    <View
      style={[styles.banner, { paddingBottom: 12 + bottom }]}
      accessibilityRole="alert"
    >
      <NavigationBar color={c.secondary} layer="sync banner" />
      <Text>{text}</Text>
    </View>
  );
}

const useStyles = themedStyles((c) => ({
  banner: {
    backgroundColor: c.secondary,
    paddingHorizontal: 16,
    paddingTop: 12,
  },
  failed: {
    flexGrow: 1,
    justifyContent: "center",
    gap: 12,
    paddingHorizontal: 24,
  },
}));

export function useAppStore(): AppStore {
  const app = use(AppStoreContext);
  if (!app) throw new Error("useAppStore outside AppStoreProvider");
  return app;
}
