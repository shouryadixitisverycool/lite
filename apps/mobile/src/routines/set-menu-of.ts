import { Haptic } from "@/ui/haptic";
import { announce } from "@/workout/announce";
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

const KEPT = "Kept the left side. Split again to undo.";

/** What a planned set's menu has in it. Null once the set is gone. */
export function setMenuOf({
  exercise,
  before,
  setKey,
  name,
  canSplit,
  justJoined,
  onSets,
  onSplit,
}: {
  exercise: DraftExercise;
  /** Its sets when the menu opened, or as you last split or joined them in it. A drop has no sides, so trying it and going back would lose the right one. */
  before: DraftExercise["sets"];
  /** Null to add one. */
  setKey: string | null;
  name: string;
  /** Counted in reps. A drop set stays even all the same. */
  canSplit: boolean;
  /** Joined since the menu opened, and no type picked after it. */
  justJoined: boolean;
  onSets: (sets: DraftExercise["sets"]) => void;
  /** Split or joined. The menu stays open, and its types go on from these. */
  onSplit: (sets: DraftExercise["sets"], joined: boolean) => void;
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
            onPress: () => {
              const next = splitSets(sets, setKey, !set.split);
              if (set.split && keptLeft(next, index)) announce(KEPT);
              onSplit(next, set.split);
            },
          }
        : null,
    note:
      justJoined && set.type !== "drop" && keptLeft(sets, index) ? KEPT : null,
    remove: {
      label: "Remove set",
      onPress: () => onSets(removeSet(sets, setKey)),
    },
  };
}
