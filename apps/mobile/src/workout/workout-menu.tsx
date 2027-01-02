import { useRouter } from "expo-router";
import { type ComponentProps, useState } from "react";
import { View } from "react-native";
import { useTrainingCount } from "@/friends/use-training-count";
import { AddNote } from "@/ui/add-note";
import { useLargeText } from "@/ui/large-text";
import { PillButton, RoundButton } from "@/ui/pill-button";
import { Popover, type Spot } from "@/ui/popover";
import { Segmented } from "@/ui/segmented";
import { themedStyles } from "@/ui/theme";
import { NotesInput } from "./components";

interface MenuProps {
  notes: string | null;
  /** Where a typed note goes, and the screen's drafts, which save or drop it with the title. */
  noteField: Pick<ComponentProps<typeof NotesInput>, "onCommit" | "drafts">;
  isPrivate: boolean;
  onPrivate: (isPrivate: boolean) => void;
  /** Null while the page has its own button for it. */
  onAddExercise: (() => void) | null;
  onDiscard: () => void;
  onClose: () => void;
}

/** The running workout's menu, out of the button at the header's right end. */
export function WorkoutMenu({
  spot,
  ...props
}: MenuProps & { spot: Spot | null }) {
  return (
    <Popover spot={spot} onClose={props.onClose}>
      <Rows {...props} />
    </Popover>
  );
}

/** Only there while the menu is open, so the note's box starts closed and friends are read only then. */
function Rows({
  notes,
  noteField,
  isPrivate,
  onPrivate,
  onAddExercise,
  onDiscard,
  onClose,
}: MenuProps) {
  const styles = useStyles();
  const router = useRouter();
  const large = useLargeText();
  const training = useTrainingCount();
  const [writing, setWriting] = useState(false);
  const note = notes?.trim() ?? "";
  /** Closes first, so what it does can ask something or open a screen. */
  const go = (then: () => void) => () => {
    onClose();
    then();
  };
  return (
    <>
      {/* Empty while you write the first note of an empty workout. The gap around it would still show. */}
      {(onAddExercise || note !== "" || !writing) && (
        <View style={[styles.row, large && styles.stacked]}>
          {onAddExercise && (
            <PillButton
              label="Exercise"
              icon="add"
              accessibilityLabel="Add exercise"
              share={!large}
              haptic="none"
              onPress={go(onAddExercise)}
            />
          )}
          {note !== "" && (
            <PillButton
              label={note}
              accessibilityLabel={`Note, ${note}`}
              expanded={writing}
              share={!large}
              onPress={() => setWriting(!writing)}
            />
          )}
          {note === "" && !writing && (
            <AddNote
              label="Add note"
              onPress={() => setWriting(true)}
              style={styles.addNote}
            />
          )}
        </View>
      )}
      {writing && (
        <NotesInput
          {...noteField}
          value={notes ?? ""}
          placeholder="How's it going?"
          label="Workout notes"
          autoFocus
          onWriting={setWriting}
        />
      )}
      <PillButton
        label="Friends"
        value={training ? `${training} training` : null}
        haptic="none"
        onPress={go(() => router.push("/friends"))}
      />
      <LastRow
        isPrivate={isPrivate}
        onPrivate={onPrivate}
        bin="Discard workout"
        onBin={go(onDiscard)}
      />
    </>
  );
}

/** A finished workout's menu. */
export function FinishedMenu({
  spot,
  isPrivate,
  onPrivate,
  onSave,
  onDelete,
  onClose,
}: Pick<MenuProps, "isPrivate" | "onPrivate" | "onClose"> & {
  spot: Spot | null;
  /** Null without a logged set: there's nothing to save. */
  onSave: (() => void) | null;
  onDelete: () => void;
}) {
  return (
    <Popover spot={spot} onClose={onClose}>
      {onSave && (
        <PillButton
          label="Save as routine"
          icon="add"
          haptic="none"
          onPress={() => {
            onClose();
            onSave();
          }}
        />
      )}
      <LastRow
        isPrivate={isPrivate}
        onPrivate={onPrivate}
        bin="Delete workout"
        onBin={() => {
          onClose();
          onDelete();
        }}
      />
    </Popover>
  );
}

/** Who can see the workout, and the bin. */
function LastRow({
  isPrivate,
  onPrivate,
  bin,
  onBin,
}: Pick<MenuProps, "isPrivate" | "onPrivate"> & {
  bin: string;
  onBin: () => void;
}) {
  const styles = useStyles();
  return (
    <View style={styles.row}>
      <View style={styles.who}>
        <Segmented
          label="Who can see this workout"
          value={isPrivate ? "me" : "friends"}
          // Every tap saves: the one it shows can be behind the last tap, or another phone.
          onChange={(who) => onPrivate(who === "me")}
          options={[
            { value: "friends", label: "Friends see it" },
            { value: "me", label: "Only me", icon: "lock" },
          ]}
        />
      </View>
      <RoundButton icon="delete" label={bin} onPress={onBin} />
    </View>
  );
}

const useStyles = themedStyles(() => ({
  row: { flexDirection: "row", alignItems: "center", gap: 8 },
  // As tall as the buttons beside it, so nothing moves when it goes.
  addNote: { marginVertical: -4 },
  stacked: { flexDirection: "column", alignItems: "stretch" },
  who: { flex: 1, minWidth: 0 },
}));
