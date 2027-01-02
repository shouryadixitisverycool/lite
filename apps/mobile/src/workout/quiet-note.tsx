import { type ComponentProps, useState } from "react";
import { AddNote } from "@/ui/add-note";
import { NotesInput } from "./components";

/** A note on a page. Until you write one it's only a quiet button. */
export function QuietNote({
  addLabel,
  addStyle,
  ...field
}: Omit<ComponentProps<typeof NotesInput>, "autoFocus" | "onWriting"> & {
  /** The button's label for a screen reader. */
  addLabel: string;
  addStyle?: ComponentProps<typeof AddNote>["style"];
}) {
  const [writing, setWriting] = useState(false);
  const empty = field.value.trim() === "";
  if (empty && !writing)
    return (
      <AddNote
        label={addLabel}
        onPress={() => setWriting(true)}
        style={addStyle}
      />
    );
  return (
    <NotesInput
      {...field}
      // An empty one is only here because you tapped.
      autoFocus={empty}
      onWriting={setWriting}
    />
  );
}
