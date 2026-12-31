import {
  type ComponentProps,
  type ComponentRef,
  useRef,
  useState,
} from "react";
import { type ScrollView, useWindowDimensions, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useAppearance } from "@/ui/appearance";
import { BottomSheet, SheetScroll } from "@/ui/bottom-sheet";
import { Icon } from "@/ui/icon";
import { Pressable } from "@/ui/pressable";
import { Segmented } from "@/ui/segmented";
import { Text, themedStyles } from "@/ui/theme";
import { announce } from "./announce";
import { NotesInput } from "./components";
import { RestDial } from "./rest-dial";
import { RestSheet } from "./rest-sheet";
import { spokenTime, timeLabel } from "./stopwatch";

type Note = Pick<
  ComponentProps<typeof NotesInput>,
  "value" | "onCommit" | "drafts"
>;
/** The one that stays with the exercise, and the one for this workout. */
type Notes = Record<"always" | "today", Note>;

/** An exercise's menu in a running workout. Mount it to open it. */
export function ExerciseMenu({
  name,
  index,
  count,
  rest,
  defaultRest,
  onRest,
  notes,
  onDetails,
  onMove,
  onRemove,
  onClose,
}: {
  name: string;
  index: number;
  count: number;
  /** Null: the default. */
  rest: number | null;
  defaultRest: number;
  /** Resolves once `rest` has it, or it couldn't save. */
  onRest: (seconds: number | null) => Promise<unknown>;
  notes: Notes;
  onDetails: () => void;
  /** Returns its new place, from 1. Null when it can't move. */
  onMove: (direction: -1 | 1) => number | null;
  onRemove: () => void;
  onClose: () => void;
}) {
  const styles = useStyles();
  const { bottom } = useSafeAreaInsets();
  const { fontScale } = useWindowDimensions();
  const floats = useAppearance().nav === "one-ui";
  const [typing, setTyping] = useState(false);
  const [writing, setWriting] = useState(false);
  const scroll = useRef<ComponentRef<typeof ScrollView>>(null);
  const noteY = useRef(0);
  // What you picked here, which `rest` can be behind while it saves.
  const [picked, setPicked] = useState<{ rest: number | null } | null>(null);
  const own = picked ? picked.rest : rest;
  const seconds = own ?? defaultRest;
  const now = useRef(seconds);
  now.current = seconds;
  const pick = (next: number | null) => {
    const mine = { rest: next };
    now.current = next ?? defaultRest;
    setPicked(mine);
    // From then on `rest` has it, and what another phone changes after it.
    void onRest(next).then(() => setPicked((p) => (p === mine ? null : p)));
  };
  const step = (by: -1 | 1) => {
    // `index` can be behind while a move saves.
    const place = onMove(by);
    if (place) announce(`${place} of ${count}`);
  };
  /** Closes first, so what it does can ask something or open a screen. */
  const go = (then: () => void) => () => {
    onClose();
    then();
  };
  const note = [notes.always.value, notes.today.value]
    .map((text) => text.trim())
    .filter(Boolean)
    .join(" · ");

  if (typing)
    return (
      <RestSheet
        title={name}
        seconds={seconds || defaultRest}
        onDone={(s) => {
          pick(s);
          setTyping(false);
        }}
        onClose={() => setTyping(false)}
      />
    );
  return (
    <BottomSheet
      avoidsKeyboard
      testID="exercise-menu"
      onClose={onClose}
      style={{
        ...styles.sheet,
        ...(floats && { ...styles.floating, marginBottom: 8 + bottom }),
      }}
    >
      <SheetScroll
        ref={scroll}
        // The keyboard leaves less room, and on a small phone the note is below it.
        onLayout={() => {
          if (writing) scroll.current?.scrollTo({ y: noteY.current });
        }}
        style={styles.scroll}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={styles.content}
      >
        <Pressable
          feedback="dim"
          onPress={go(onDetails)}
          accessibilityRole="link"
          accessibilityLabel={name}
          accessibilityHint="Opens the exercise"
          style={styles.title}
        >
          <View style={styles.titleText}>
            <Text role="title">{name}</Text>
            <Text role="small">Records, charts, muscles</Text>
          </View>
          <Icon name="chevron_right" color="muted" />
        </Pressable>
        <View style={styles.well}>
          <Text style={styles.wellTitle}>Rest after each set</Text>
          <RestDial
            seconds={seconds}
            now={now}
            onChange={pick}
            onType={() => {
              // The pad takes the sheet's place. Coming back to an open field would bring the keyboard up again.
              setWriting(false);
              setTyping(true);
            }}
          />
          {own === null ? (
            <View style={styles.under}>
              <Text role="small">Your default rest</Text>
            </View>
          ) : (
            <Pressable
              haptic="tick"
              onPress={() => {
                pick(null);
                announce(
                  `Default, ${defaultRest === 0 ? "off" : spokenTime(defaultRest)}`,
                );
              }}
              accessibilityRole="button"
              style={styles.under}
            >
              <Text style={styles.link}>
                Back to default, {timeLabel(defaultRest)}
              </Text>
            </Pressable>
          )}
        </View>
        {writing ? (
          <View
            onLayout={(e) => {
              noteY.current = e.nativeEvent.layout.y;
            }}
          >
            <NoteBox notes={notes} />
          </View>
        ) : (
          <Pressable
            haptic="tap"
            onPress={() => setWriting(true)}
            accessibilityRole="button"
            accessibilityLabel={note ? `Note, ${note}` : "Add note"}
            style={styles.note}
          >
            {!note && <Icon name="add" size="small" />}
            <Text
              style={note ? styles.noteText : styles.strong}
              numberOfLines={2}
            >
              {note || "Note"}
            </Text>
          </Pressable>
        )}
        <View style={styles.foot}>
          <View style={[styles.move, { minWidth: 104 + 70 * fontScale }]}>
            <Arrow by={-1} off={index <= 0} name={name} onMove={step} />
            <View style={styles.place}>
              <Text style={styles.moveText}>Move exercise</Text>
              <Text role="small" accessibilityLiveRegion="polite">
                {index + 1} of {count}
              </Text>
            </View>
            <Arrow by={1} off={index >= count - 1} name={name} onMove={step} />
          </View>
          <Pressable
            haptic="tap"
            onPress={go(onRemove)}
            accessibilityRole="button"
            accessibilityLabel={`Remove ${name}`}
            style={styles.bin}
          >
            <Icon name="delete" />
          </Pressable>
        </View>
      </SheetScroll>
    </BottomSheet>
  );
}

/** The menu stays open, so three places is three taps. */
function Arrow({
  by,
  off,
  name,
  onMove,
}: {
  by: -1 | 1;
  off: boolean;
  name: string;
  onMove: (direction: -1 | 1) => void;
}) {
  const styles = useStyles();
  return (
    <Pressable
      haptic="tick"
      disabled={off}
      onPress={() => onMove(by)}
      accessibilityRole="button"
      accessibilityLabel={`Move ${name} ${by < 0 ? "up" : "down"}`}
      accessibilityState={{ disabled: off }}
      style={[styles.arrow, off && styles.off]}
    >
      <Icon name={by < 0 ? "arrow_upward" : "arrow_downward"} size="small" />
    </Pressable>
  );
}

/** Both notes in one box. The picker under it says how long the one you write stays. */
function NoteBox({ notes }: { notes: Notes }) {
  const styles = useStyles();
  const [kind, setKind] = useState<keyof Notes>(
    notes.today.value && !notes.always.value ? "today" : "always",
  );
  const always = kind === "always";
  const has = (k: keyof Notes) => notes[k].value.trim() !== "";
  return (
    <View style={styles.box}>
      <NotesInput
        // A field of its own for each, so changing over saves the one you leave.
        key={kind}
        {...notes[kind]}
        placeholder={always ? "Seat height, grip" : "How did it go?"}
        label={always ? "Note for every time" : "Note for today"}
        autoFocus
      />
      <Segmented
        label="How long the note stays"
        value={kind}
        onChange={setKind}
        options={[
          {
            value: "always",
            label: "Every time",
            ...(has("always") && { icon: "check" as const }),
          },
          {
            value: "today",
            label: "Today only",
            ...(has("today") && { icon: "check" as const }),
          },
        ]}
      />
      <Text role="small">
        {always
          ? "Shows every time you do it. Only you see it."
          : "Stays with this workout. Friends see it."}
      </Text>
    </View>
  );
}

const useStyles = themedStyles((c) => ({
  sheet: {
    maxHeight: "88%",
    borderTopLeftRadius: 28,
    borderTopRightRadius: 28,
    paddingTop: 20,
  },
  floating: { marginHorizontal: 8, borderRadius: 28, paddingBottom: 16 },
  scroll: { flexGrow: 0, flexShrink: 1 },
  content: { gap: 16 },
  title: {
    minHeight: 48,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  titleText: { flex: 1, gap: 2 },
  well: {
    borderRadius: 24,
    paddingHorizontal: 12,
    paddingTop: 10,
    backgroundColor: c.background,
  },
  wellTitle: { fontSize: 14, color: c.muted, textAlign: "center" },
  under: { minHeight: 48, alignItems: "center", justifyContent: "center" },
  link: { fontSize: 14, fontWeight: "600", textAlign: "center" },
  note: {
    minHeight: 56,
    borderRadius: 24,
    paddingHorizontal: 18,
    paddingVertical: 12,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    backgroundColor: c.background,
  },
  strong: { fontWeight: "600" },
  noteText: { flex: 1 },
  box: { gap: 12 },
  // Large text on a small phone puts the bin under the arrows, or "exercise" breaks in two.
  foot: {
    flexDirection: "row",
    flexWrap: "wrap",
    justifyContent: "flex-end",
    alignItems: "center",
    gap: 8,
  },
  move: {
    flex: 1,
    minHeight: 56,
    borderRadius: 28,
    paddingHorizontal: 4,
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: c.secondary,
  },
  place: { flex: 1, minWidth: 0, alignItems: "center", paddingVertical: 6 },
  moveText: { fontWeight: "600", textAlign: "center" },
  arrow: {
    width: 48,
    height: 48,
    alignItems: "center",
    justifyContent: "center",
  },
  off: { opacity: 0.3 },
  bin: {
    width: 56,
    height: 56,
    borderRadius: 28,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: c.secondary,
  },
}));
