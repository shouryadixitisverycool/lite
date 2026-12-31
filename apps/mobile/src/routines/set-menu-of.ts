import { Haptic } from "@/ui/haptic";
import { setNumber } from "@/workout/logic";
import type { SetMenuContent } from "@/workout/set-menu";
import { typeActions } from "@/workout/set-type";
import {
  addSetOfType,
  changeSetType,
  type DraftExercise,
  keptLeft,
  removeSet,
  setTypeName,
  splitSets,
} from "./logic";

/** What a planned set's menu has in it. Null once the set is gone. */
export function setMenuOf({
  exercise,
  before,
  setKey,
  name,
  canSplit,
  onSets,
}: {
  exercise: DraftExercise;
  /** Its sets when the menu opened. A drop has no sides, so trying it and going back would lose the right one. */
  before: DraftExercise["sets"];
  /** Null to add one. */
  setKey: string | null;
  name: string;
  /** Counted in reps. A drop set stays even all the same. */
  canSplit: boolean;
  onSets: (sets: DraftExercise["sets"]) => void;
}): SetMenuContent | null {
  const { sets } = exercise;
  const types = sets.map((s) => s.type);
  if (setKey === null)
    return {
      title: "Add set",
      name,
      types: typeActions(setNumber(types, types.length), (type) => {
        Haptic.tap();
        onSets(addSetOfType(sets, type));
      }),
      remove: null,
    };
  const index = sets.findIndex((s) => s.key === setKey);
  const set = sets[index];
  if (!set) return null;
  // The badge's own number, which leaves warm-ups out.
  const number = setNumber(types, index);
  return {
    title: set.type === "normal" ? `Set ${number}` : setTypeName(set.type),
    name,
    types: typeActions(
      number,
      (type) => onSets(changeSetType(before, setKey, type)),
      { current: set.type },
    ),
    more:
      canSplit && set.type !== "drop"
        ? {
            // For this set and the later ones.
            label: set.split ? "Join left and right" : "Split left and right",
            stays: true,
            onPress: () => onSets(splitSets(sets, setKey, !set.split)),
          }
        : null,
    note:
      !set.split && keptLeft(sets, index)
        ? "Kept the left side. Split again to undo."
        : null,
    remove: {
      label: "Remove set",
      onPress: () => onSets(removeSet(sets, setKey)),
    },
  };
}
