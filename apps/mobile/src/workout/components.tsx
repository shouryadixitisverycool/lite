// Text fields that save themselves. Free of any look beyond the kit's.
import { MAX_NOTES_LENGTH, MAX_TITLE_LENGTH } from "@lite/core";
import {
  useCallback,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
} from "react";
import { workoutClock } from "@/history/logic";
import { Field, T } from "@/ui/kit";

/** Time since the workout started. Its own component, so only it re-renders each second. */
export function WorkoutClock({ startedAt }: { startedAt: string }) {
  const [, tick] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    const t = setInterval(tick, 1000);
    return () => clearInterval(t);
  }, []);
  const label = workoutClock(Date.parse(startedAt), Date.now());
  return (
    <T
      as="title"
      accessibilityLabel={`Elapsed ${label}`}
      accessibilityLiveRegion="none"
    >
      {label}
    </T>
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
export function TitleField({
  value,
  drafts,
  onCommit,
  onDraftChange,
}: {
  value: string;
  drafts?: Drafts | undefined;
  onCommit: (title: string) => Promise<CommitResult> | CommitResult;
  onDraftChange?: ((title: string) => void) | undefined;
}) {
  const d = useDraft({ value, pending: titlePending, onCommit, drafts });
  return (
    <Field
      label="Workout title"
      icon="edit"
      value={d.draft}
      onChangeText={(t) => {
        d.setDraft(t);
        onDraftChange?.(t);
      }}
      onFocus={d.onFocus}
      onBlur={d.onBlur}
      maxLength={MAX_TITLE_LENGTH}
      returnKeyType="done"
      selectTextOnFocus
    />
  );
}

/** A note, saved when you leave it. Blank removes it. */
export function NoteField({
  value,
  label,
  drafts,
  onCommit,
  autoFocus,
}: {
  value: string;
  label: string;
  drafts?: Drafts | undefined;
  onCommit: (text: string) => Promise<CommitResult> | CommitResult;
  autoFocus?: boolean | undefined;
}) {
  const d = useDraft({ value, pending: notesPending, onCommit, drafts });
  return (
    <Field
      label={label}
      icon="note"
      value={d.draft}
      onChangeText={d.setDraft}
      onFocus={d.onFocus}
      onBlur={d.onBlur}
      maxLength={MAX_NOTES_LENGTH}
      autoFocus={autoFocus}
      multiline
    />
  );
}
