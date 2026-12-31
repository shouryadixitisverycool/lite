import {
  type ComponentProps,
  type ComponentRef,
  useRef,
  useState,
} from "react";
import { type ScrollView, View } from "react-native";
import { Icon } from "@/ui/icon";
import { Pressable } from "@/ui/pressable";
import { Segmented } from "@/ui/segmented";
import { Text, themedStyles } from "@/ui/theme";
import { announce } from "./announce";
import { NotesInput } from "./components";
import { ExerciseFoot } from "./exercise-foot";
import { MenuSheet } from "./menu-sheet";
import { DefaultLine, RestWell } from "./rest-menu";
import { RestSheet } from "./rest-sheet";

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
    .join(", ");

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
    <MenuSheet
      testID="exercise-menu"
      scrollRef={scroll}
      // The keyboard leaves less room, and on a small phone the note is below it.
      onLayout={() => {
        if (writing) scroll.current?.scrollTo({ y: noteY.current });
      }}
      onClose={onClose}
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
      <RestWell
        title="Rest after each set"
        seconds={seconds}
        now={now}
        onChange={pick}
        onType={() => {
          // The pad takes the sheet's place. Coming back to an open field would bring the keyboard up again.
          setWriting(false);
          setTyping(true);
        }}
        under={
          <DefaultLine
            own={own !== null}
            defaultSeconds={defaultRest}
            onDefault={() => pick(null)}
          />
        }
      />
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
      <ExerciseFoot
        name={name}
        index={index}
        count={count}
        onMove={step}
        onRemove={go(onRemove)}
      />
    </MenuSheet>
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
  title: {
    minHeight: 48,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  titleText: { flex: 1, gap: 2 },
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
}));
