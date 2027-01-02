// The top of the Account page: you, standing there with what you trained lately,
// and your name, which you change where it is.
import {
  MAX_DISPLAY_NAME_LENGTH,
  readSelfHome,
  type SqlDatabase,
} from "@lite/core";
import {
  type Dispatch,
  type ReactNode,
  type SetStateAction,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  TextInput,
  useWindowDimensions,
  View,
  type ViewInstance,
} from "react-native";
import { useAppStore } from "@/data/app-store";
import { heatOfWork } from "@/friends/figure";
import { MONTHS_SHORT } from "@/history/logic";
import { useSelfRead } from "@/history/use-self-read";
import { nameSize } from "@/routines/page";
import { useGlWorks } from "@/stage/gl-support";
import { me } from "@/stage/people";
import { standing } from "@/stage/person-figure";
import { PersonPanel, wordsPart } from "@/stage/person-panel";
import { Button } from "@/ui/button";
import { useLargeText } from "@/ui/large-text";
import { Pressable } from "@/ui/pressable";
import { focusScreenReader } from "@/ui/screen-reader";
import { fonts, Text, themedStyles, useColors } from "@/ui/theme";
import { notify } from "./confirm";
import { useMounted } from "./hooks";
import { plural } from "./logic";
import { useKeepInView } from "./page";
import { saveProfile } from "./profile";

const PANEL = 372;
/** The name's smallest and biggest size. */
const SIZES = [34, 104] as const;
/** Changing the name. `typed` is null until the first key, so until then the field follows a sync. */
type Edit = { typed: string | null };
/** Enough for the muscles you trained this week. */
const RECENT = 10;

const monthYear = (iso: string) => {
  const d = new Date(iso);
  return `${MONTHS_SHORT[d.getMonth()]} ${d.getFullYear()}`;
};

export function YouSection({
  savedName,
  onSaved,
}: {
  /** The name in the local profile row, or null before there is one. */
  savedName: string | null;
  /** Re-reads the profile, so `savedName` shows the write. */
  onSaved: () => Promise<void>;
}) {
  const styles = useStyles();
  const { ownerId, session } = useAppStore();
  const { username, createdAt } = session.user;
  const name = savedName ?? username;
  const read = useCallback(
    (db: SqlDatabase, nowMs: number) =>
      readSelfHome(db, {
        ownerId,
        nowMs,
        calendarDays: 7,
        recentWorkoutsLimit: RECENT,
      }),
    [ownerId],
  );
  const { data, nowMs } = useSelfRead(read, "Couldn't load your workouts");
  const figure = useMemo(
    () =>
      standing(
        heatOfWork(
          (data?.recentWorkouts ?? []).map((w) => ({
            primaryMuscles: w.primaryMuscles,
            secondaryMuscles: [],
            // A set works one of its muscles the most, so they share the sets.
            sets: w.totalSets / Math.max(1, w.primaryMuscles.length),
            ageMs: nowMs - Date.parse(w.startedAt),
          })),
        ),
      ),
    [data, nowMs],
  );
  const works = useGlWorks();
  const large = useLargeText();
  const { width, fontScale } = useWindowDimensions();
  const workouts = data?.stats.totalWorkouts ?? 0;
  // While you type, Save stays over the keyboard too.
  const keep = useKeepInView();
  const top = useRef(0);
  const card = useRef({ y: 0, height: 0 });
  const typing = useRef(false);
  // Here, so what you typed stays when the 3D fails and the words move out of its panel.
  const [edit, setEdit] = useState<Edit | null>(null);
  const show = () =>
    keep(
      typing.current
        ? {
            x: 0,
            y: top.current + card.current.y,
            width,
            height: card.current.height,
          }
        : null,
    );
  const words = (
    <View
      style={styles.words}
      testID="name-card"
      onLayout={(e) => {
        const { y, height } = e.nativeEvent.layout;
        card.current = { y, height };
        if (typing.current) show();
      }}
    >
      <Name
        saved={name}
        onSaved={onSaved}
        edit={edit}
        setEdit={setEdit}
        width={
          works ? width * wordsPart(fontScale, large, width) - 16 : width - 32
        }
        onTyping={(now) => {
          typing.current = now;
          show();
        }}
      >
        <View style={styles.facts}>
          <Text style={styles.strong}>@{username}</Text>
          <Text style={styles.quiet}>Since {monthYear(createdAt)}</Text>
          {/* Last, so nothing moves when it's read. */}
          {workouts > 0 && (
            <Text style={styles.quiet}>{plural(workouts, "workout")}</Text>
          )}
        </View>
      </Name>
    </View>
  );
  return (
    <View
      style={works && styles.wide}
      onLayout={(e) => {
        top.current = e.nativeEvent.layout.y;
      }}
    >
      {works ? (
        <PersonPanel
          person={me()}
          figure={figure}
          label="You, with the muscles you trained lately"
          testID="you"
          style={styles.panel}
        >
          {words}
        </PersonPanel>
      ) : (
        words
      )}
    </View>
  );
}

/**
 * Your display name, as big as it fits. A tap types over it in place. It's a
 * profile patch that syncs to your other devices.
 */
function Name({
  saved,
  onSaved,
  edit,
  setEdit,
  width,
  onTyping,
  children,
}: {
  saved: string;
  onSaved: () => Promise<void>;
  /** Null while it shows the saved name. */
  edit: Edit | null;
  setEdit: Dispatch<SetStateAction<Edit | null>>;
  width: number;
  onTyping: (typing: boolean) => void;
  /** What's under it while you aren't changing it. */
  children: ReactNode;
}) {
  const styles = useStyles();
  const c = useColors();
  const app = useAppStore();
  const mounted = useMounted();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [justSaved, setJustSaved] = useState(false);
  // The field can go away without a blur.
  const told = useRef(onTyping);
  useEffect(() => {
    told.current = onTyping;
  });
  const editing = edit !== null;
  const button = useRef<ViewInstance>(null);
  const wasEditing = useRef(editing);
  useEffect(() => {
    if (!editing) told.current(false);
    // The field and its buttons are gone, and a screen reader was on them.
    if (!editing && wasEditing.current) focusScreenReader(button);
    wasEditing.current = editing;
  }, [editing]);

  const draft = edit?.typed ?? null;
  const shown = draft ?? saved;
  const size = nameSize(
    shown || "Name",
    { width: width - 4, height: PANEL * 0.62 },
    SIZES,
  );
  const type = {
    fontFamily: fonts.condensed,
    fontSize: size,
    lineHeight: size * 1.1,
    color: c.text,
  };
  const stop = () => {
    setEdit(null);
    setError(null);
    setJustSaved(false);
  };

  const save = async () => {
    if (busy) return;
    if (draft === null || draft.trim() === saved) return stop();
    setBusy(true);
    setError(null);
    const r = await saveProfile(app, { displayName: draft });
    if (!mounted.current) {
      if (!r.ok) notify("Couldn't save your name", "Try again.");
      return;
    }
    if (!r.ok) {
      setBusy(false);
      return setError(r.message);
    }
    // Re-read first, so it doesn't show the old name for a frame.
    await onSaved();
    if (!mounted.current) return;
    setBusy(false);
    // Text typed while it saved stays as the new draft.
    setEdit((e) => (e?.typed === draft ? null : e));
    setJustSaved(true);
  };

  if (!editing)
    return (
      <View style={{ width }}>
        <Pressable
          ref={button}
          style={styles.change}
          feedback="dim"
          onPress={() => {
            setEdit({ typed: null });
            setJustSaved(false);
          }}
          accessibilityRole="button"
          accessibilityLabel={`Change name, ${saved}`}
        >
          {/* The size is fitted to the room, so it can't grow with the phone's text. */}
          <Text role="readout" allowFontScaling={false} style={type}>
            {saved}
          </Text>
          <Text role="small">Change name</Text>
        </Pressable>
        {justSaved && (
          <Text role="small" accessibilityLiveRegion="polite">
            Saved. Friends see it after the next sync.
          </Text>
        )}
        {children}
      </View>
    );
  return (
    <View style={[styles.editing, { width }]}>
      <View style={[styles.field, error !== null && styles.fieldWrong]}>
        {/* Unseen, it makes the field as tall as the words in it. */}
        <Text
          role="readout"
          allowFontScaling={false}
          aria-hidden
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
          style={[type, styles.unseen]}
        >
          {shown || "Name"}
        </Text>
        <TextInput
          autoFocus
          multiline
          submitBehavior="blurAndSubmit"
          allowFontScaling={false}
          value={shown}
          onChangeText={(t) => {
            setEdit({ typed: t.replace(/\s*\n\s*/g, " ") });
            setError(null);
          }}
          onFocus={() => onTyping(true)}
          onBlur={() => onTyping(false)}
          onSubmitEditing={() => void save()}
          maxLength={MAX_DISPLAY_NAME_LENGTH}
          autoCapitalize="words"
          autoCorrect={false}
          returnKeyType="done"
          scrollEnabled={false}
          accessibilityLabel="Name your friends see"
          selectionColor={c.selection}
          cursorColor={c.text}
          style={[styles.input, type]}
        />
      </View>
      <Text
        role="small"
        style={error !== null && styles.wrong}
        accessibilityLiveRegion="polite"
      >
        {error ?? "Your friends see this name."}
      </Text>
      <View style={styles.buttons}>
        <Button
          label="Save"
          kind="primary"
          busy={busy}
          accessibilityLabel="Save name"
          onPress={() => void save()}
        />
        <Button label="Cancel" kind="plain" disabled={busy} onPress={stop} />
      </View>
    </View>
  );
}

const useStyles = themedStyles((c) => ({
  // Out to the screen's edges, which the page's padding keeps off.
  wide: { marginHorizontal: -16, marginTop: -16 },
  panel: { minHeight: PANEL },
  words: { paddingTop: 8 },
  facts: { paddingTop: 8, gap: 2 },
  strong: { fontWeight: "600" },
  quiet: { color: c.muted },
  wrong: { color: c.error },
  change: { minHeight: 48 },
  editing: { gap: 12 },
  field: { borderBottomWidth: 2, borderColor: c.text },
  fieldWrong: { borderColor: c.error },
  unseen: { opacity: 0 },
  input: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    padding: 0,
    textAlignVertical: "top",
    outlineWidth: 0,
  },
  buttons: { flexDirection: "row", flexWrap: "wrap", gap: 4 },
}));
