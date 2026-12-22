import { MAX_NOTES_LENGTH, MAX_TITLE_LENGTH } from "@lite/core";
import {
  type ComponentRef,
  useCallback,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
} from "react";
import { TextInput } from "react-native";
import { workoutClock } from "@/history/logic";
import { Text, themedStyles, type, useColors } from "@/ui/theme";

/** Elapsed time since the workout started, ticking each second. Its own component, so only it re-renders. */
export function WorkoutClock({ startedAt }: { startedAt: string }) {
  const styles = useStyles();
  const [, tick] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    const t = setInterval(tick, 1000);
    return () => clearInterval(t);
  }, []);
  const label = workoutClock(Date.parse(startedAt), Date.now());
  return (
    <Text
      style={styles.clock}
      accessibilityLabel={`Elapsed ${label}`}
      // The clock changes every second; reading it out each time would drown the screen reader.
      accessibilityLiveRegion="none"
    >
      {label}
    </Text>
  );
}

/** What a field's save resolves to. False means the write failed and the field goes back to the saved text. */
export type CommitResult = boolean | undefined;

/**
 * Unsaved title and note edits on one screen. Text fields save on blur, but
 * tapping Finish or Back with the keyboard up doesn't always blur first, so
 * the screen flushes them before writes that end the edit, and each field
 * also saves when it unmounts unless the edits were dropped.
 */
export interface Drafts {
  /** Saves every field with unsaved edits, now. */
  flush(): void;
  /** The edits no longer matter (the workout is being deleted): skip saving on unmount. */
  drop(): void;
  /** Undoes `drop()`, e.g. when the delete failed and the screen stays. */
  keep(): void;
  readonly dropped: boolean;
  register(save: () => void): () => void;
}

export function useDrafts(): Drafts {
  const saves = useRef(new Set<() => void>());
  const dropped = useRef(false);
  return useMemo(
    () => ({
      flush() {
        for (const save of [...saves.current]) save();
      },
      drop() {
        dropped.current = true;
      },
      keep() {
        dropped.current = false;
      },
      get dropped() {
        return dropped.current;
      },
      register(save) {
        saves.current.add(save);
        return () => {
          saves.current.delete(save);
        };
      },
    }),
    [],
  );
}

/**
 * A text field's draft against its saved value. `pending` turns the draft
 * into the text to save, or null when there's nothing to save.
 */
function useDraft({
  value,
  pending,
  onCommit,
  drafts,
}: {
  value: string;
  pending: (draft: string, value: string) => string | null;
  onCommit: (text: string) => Promise<CommitResult> | CommitResult;
  drafts?: Drafts | undefined;
}) {
  const [draft, setDraft] = useState(value);
  const focused = useRef(false);
  const mounted = useRef(true);
  const latest = useRef({ draft, value, pending, onCommit });
  latest.current = { draft, value, pending, onCommit };
  // The text last sent to `onCommit`. Until `value` catches up, a second save
  // of the same text (flush then unmount, Done then blur) is skipped.
  const committed = useRef<string | null>(null);
  // Follow the saved text (another device changed it) unless mid-edit.
  useEffect(() => {
    committed.current = null;
    if (!focused.current) setDraft(value);
  }, [value]);
  const save = useCallback(() => {
    // Dropped edits stay unsaved on every path: blur, Done, flush and unmount.
    if (drafts?.dropped) return;
    const { draft, value, pending, onCommit } = latest.current;
    // Compare with a save still in flight, not only the last read: saving B
    // and then typing back to A must save A again.
    const text = pending(draft, committed.current ?? value);
    if (text === null) {
      // A blank title goes back to the saved one.
      if (mounted.current && draft !== value && draft.trim() === "")
        setDraft(value);
      return;
    }
    if (text === committed.current) return;
    committed.current = text;
    void Promise.resolve(onCommit(text)).then((ok) => {
      if (ok !== false) return;
      committed.current = null;
      // Back to the saved text, unless the user is already typing again.
      if (mounted.current && !focused.current) setDraft(latest.current.value);
    });
  }, [drafts]);
  useEffect(() => {
    mounted.current = true;
    const unregister = drafts?.register(save);
    return () => {
      mounted.current = false;
      unregister?.();
      save();
    };
  }, [drafts, save]);
  return {
    draft,
    setDraft: (t: string) => {
      setDraft(t);
      latest.current.draft = t;
    },
    onFocus: () => {
      focused.current = true;
    },
    onBlur: () => {
      focused.current = false;
      save();
    },
  };
}

const titlePending = (draft: string, value: string) => {
  const t = draft.trim();
  return t.length === 0 || t === value ? null : t;
};

const notesPending = (draft: string, value: string) =>
  draft.trim() === value.trim() ? null : draft;

/** A workout title, edited in place. Blank goes back to the saved title. */
export function TitleInput({
  value,
  onCommit,
  onDraftChange,
  drafts,
}: {
  value: string;
  onCommit: (title: string) => Promise<CommitResult> | CommitResult;
  /** Every keystroke, for a screen that needs the unsaved title. */
  onDraftChange?: (title: string) => void;
  drafts?: Drafts;
}) {
  const styles = useStyles();
  const c = useColors();
  const field = useDraft({ value, pending: titlePending, onCommit, drafts });
  // Every change, including a reset after a failed save or a rename from
  // another device, so the screen never holds a stale title.
  const report = useRef(onDraftChange);
  report.current = onDraftChange;
  useEffect(() => {
    report.current?.(field.draft);
  }, [field.draft]);
  return (
    <TextInput
      value={field.draft}
      onChangeText={field.setDraft}
      onFocus={field.onFocus}
      onBlur={field.onBlur}
      onSubmitEditing={field.onBlur}
      returnKeyType="done"
      maxLength={MAX_TITLE_LENGTH}
      accessibilityLabel="Workout title"
      placeholder="Workout"
      placeholderTextColor={c.muted}
      selectionColor={c.primary}
      style={styles.titleInput}
    />
  );
}

/** A multi-line note that saves when the field loses focus. */
export function NotesInput({
  value,
  placeholder,
  label,
  focusRequest = 0,
  onCommit,
  onBlur,
  drafts,
}: {
  value: string;
  placeholder: string;
  label: string;
  /** Bump it to put the cursor in the field, e.g. from an "Edit notes" menu item. */
  focusRequest?: number;
  onCommit: (text: string) => Promise<CommitResult> | CommitResult;
  /** After the field saved (or had nothing to save) on losing focus, with the text it holds. */
  onBlur?: (draft: string) => void;
  drafts?: Drafts;
}) {
  const styles = useStyles();
  const c = useColors();
  const ref = useRef<ComponentRef<typeof TextInput>>(null);
  const field = useDraft({ value, pending: notesPending, onCommit, drafts });
  useEffect(() => {
    if (focusRequest === 0) return;
    // After the sheet that asked has finished closing, or focus goes nowhere.
    const t = setTimeout(() => ref.current?.focus(), 350);
    return () => clearTimeout(t);
  }, [focusRequest]);
  return (
    <TextInput
      ref={ref}
      value={field.draft}
      onChangeText={field.setDraft}
      onFocus={field.onFocus}
      onBlur={() => {
        field.onBlur();
        onBlur?.(field.draft);
      }}
      multiline
      maxLength={MAX_NOTES_LENGTH}
      accessibilityLabel={label}
      placeholder={placeholder}
      placeholderTextColor={c.muted}
      selectionColor={c.primary}
      style={styles.notesInput}
    />
  );
}

const useStyles = themedStyles((c) => ({
  titleInput: {
    ...type(38, "800"),
    color: c.text,
    paddingVertical: 0,
    paddingHorizontal: 0,
  },
  notesInput: {
    minHeight: 40,
    ...type(19),
    color: c.text,
    borderLeftWidth: 4,
    borderLeftColor: c.secondary,
    paddingLeft: 12,
    paddingVertical: 4,
    textAlignVertical: "top",
  },
  clock: { fontSize: 22, fontWeight: "800", fontVariant: ["tabular-nums"] },
}));
