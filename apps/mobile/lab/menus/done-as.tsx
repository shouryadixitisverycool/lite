// How you do an exercise, from its menu.
import { type DoneAs, readDoneAs, type Uuid } from "@lite/core";
import { useCallback, useEffect, useState } from "react";
import { View } from "react-native";
import { useAppStore } from "@/data/app-store";
import { writeLocal } from "@/data/write";
import type { DraftSet } from "@/routines/logic";
import { splitSets } from "@/routines/logic";
import { NOTHING_CHANGED, notifyFailure } from "@/settings/failure";
import { Text, themedStyles, useColors } from "@/ui/theme";
import { DoneAsPicker } from "@/workout/done-as";
import { workoutEdits } from "@/workout/edits";
import { Body } from "@/workout/sides";
import { countsSides, doneAsFor } from "@/workout/sides-logic";
import { LinkRow } from "./link-row";
import { MenuSheet } from "./sheet";

const NAMES: Record<DoneAs, string> = {
  once: "Both sides together",
  each: "The same on each side",
  leftRight: "Left, then right",
  left: "Left side only",
  right: "Right side only",
};

/** The answer, and a way to save another. Undefined until it's read. */
export function useDoneAs(exerciseId: Uuid | undefined) {
  const app = useAppStore();
  const [read, setRead] = useState<{ id: Uuid; doneAs: DoneAs }>();
  useEffect(() => {
    if (!exerciseId) return;
    let live = true;
    void app.store
      .read((db) => readDoneAs(db, { ownerId: app.ownerId, exerciseId }))
      .then(
        (doneAs) => live && setRead({ id: exerciseId, doneAs }),
        () => {},
      );
    return () => {
      live = false;
    };
  }, [app, exerciseId]);
  const doneAs = read && read.id === exerciseId ? read.doneAs : undefined;
  const save = useCallback(
    (next: DoneAs) => {
      if (!exerciseId) return;
      setRead({ id: exerciseId, doneAs: next });
      writeLocal(app, (tx) =>
        workoutEdits(app).doneAs(tx, exerciseId, next),
      ).catch((e: unknown) => {
        if (doneAs) setRead({ id: exerciseId, doneAs });
        notifyFailure("Couldn't save", e, NOTHING_CHANGED);
      });
    },
    [app, exerciseId, doneAs],
  );
  return { doneAs, save };
}

export function DoneAsRow({
  doneAs,
  kind,
  onPress,
}: {
  doneAs: DoneAs | undefined;
  kind: string;
  onPress: () => void;
}) {
  const styles = useStyles();
  const c = useColors();
  const value = doneAs && doneAsFor(kind, doneAs);
  const one = value === "left" || value === "right";
  return (
    <LinkRow
      label="How you do it"
      value={value ? NAMES[value] : null}
      icon={
        <View style={styles.picture}>
          {value && (
            <Body
              sides={value === "leftRight" || one ? 2 : 1}
              size={28}
              color={c.text}
              only={one ? value : undefined}
            />
          )}
        </View>
      }
      onPress={onPress}
    />
  );
}

/** A plan's sets for an answer: a left and a right side for "Left, then right", and even for the rest. */
export function planFor(sets: readonly DraftSet[], doneAs: DoneAs): DraftSet[] {
  const first = sets[0]?.key;
  return first === undefined
    ? []
    : splitSets(sets, first, doneAs === "leftRight");
}

/** True when joining would drop a right side with numbers of its own. */
const differs = (sets: readonly DraftSet[]) =>
  sets.some(
    (s) => s.split && (s.rightWeight !== s.weight || s.rightReps !== s.reps),
  );

/** The question, over a routine you're editing. The plan behind it follows as you pick. */
export function DoneAsSheet({
  visible,
  name,
  kind,
  doneAs,
  sets,
  onChange,
  onClose,
}: {
  visible: boolean;
  name: string;
  kind: string;
  doneAs: DoneAs;
  /** The exercise's sets in this routine from before you picked anything here. */
  sets: readonly DraftSet[];
  onChange: (doneAs: DoneAs) => void;
  onClose: () => void;
}) {
  const styles = useStyles();
  const value = doneAsFor(kind, doneAs);
  const plan = countsSides(kind) ? "weight and reps" : "reps";
  return (
    <MenuSheet visible={visible} onClose={onClose}>
      <View style={styles.title}>
        <Text role="title" accessibilityRole="header">
          {name}
        </Text>
        <Text role="small">For every workout, not only this routine</Text>
      </View>
      <DoneAsPicker value={value} kind={kind} onChange={onChange} />
      <Text role="small" accessibilityLiveRegion="polite">
        {value === "leftRight"
          ? "Each set here has a left and a right side."
          : value === "left" || value === "right"
            ? `Each set here is for your ${value} side.`
            : differs(sets)
              ? `Each set here is for both sides, with the ${plan} you had for left.`
              : "Each set here is for both sides."}
      </Text>
    </MenuSheet>
  );
}

const useStyles = themedStyles(() => ({
  title: { gap: 2 },
  picture: {
    width: 32,
    height: 32,
    alignItems: "center",
    justifyContent: "center",
  },
}));
