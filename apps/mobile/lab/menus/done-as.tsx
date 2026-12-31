// How you do an exercise, from its menu.
import { type DoneAs, readDoneAs, type Uuid } from "@lite/core";
import { useEffect, useState } from "react";
import { View } from "react-native";
import { useAppStore } from "@/data/app-store";
import type { DraftSet } from "@/routines/logic";
import { splitSets } from "@/routines/logic";
import { Text, themedStyles, useColors } from "@/ui/theme";
import { DoneAsPicker } from "@/workout/done-as";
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

/** The saved answer. Undefined until it's read. */
export function useDoneAs(exerciseId: Uuid | undefined): DoneAs | undefined {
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
  return read && read.id === exerciseId ? read.doneAs : undefined;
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

/** The right sides that joining took out of the plan, by their set's key. */
export type RightSides = Map<string, DraftSet>;

/**
 * A plan's sets for an answer: a left and a right side for "Left, then right",
 * and even for the rest. A right side with numbers of its own goes into
 * `taken` when it's joined, and comes back from there.
 */
export function planFor(
  sets: readonly DraftSet[],
  doneAs: DoneAs,
  taken: RightSides,
): DraftSet[] {
  const first = sets[0]?.key;
  if (first === undefined) return [];
  if (doneAs !== "leftRight") {
    for (const s of sets)
      if (s.split && (s.rightWeight !== s.weight || s.rightReps !== s.reps))
        taken.set(s.key, s);
    return splitSets(sets, first, false);
  }
  return splitSets(sets, first, true).map((s, i) => {
    const right = sets[i]?.split ? undefined : taken.get(s.key);
    if (!right || !s.split) return s;
    return {
      ...s,
      rightWeight: right.rightWeight,
      rightReps: right.rightReps,
      loadedRightWeight: right.loadedRightWeight,
      fill: {
        ...s.fill,
        rightWeight: right.fill.rightWeight,
        rightReps: right.fill.rightReps,
      },
    };
  });
}

/** The question, over a routine you're editing. The plan behind it follows as you pick. */
export function DoneAsSheet({
  visible,
  name,
  kind,
  doneAs,
  tookRight,
  onChange,
  onClose,
}: {
  visible: boolean;
  name: string;
  kind: string;
  doneAs: DoneAs;
  /** Whether joining took right sides with numbers of their own out of the plan. */
  tookRight: boolean;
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
        <Text role="small">
          Changes it everywhere, once you save this routine
        </Text>
      </View>
      <DoneAsPicker value={value} kind={kind} onChange={onChange} />
      <Text role="small" accessibilityLiveRegion="polite">
        {value === "leftRight"
          ? "Each set here has a left and a right side."
          : value === "left" || value === "right"
            ? `Each set here is for your ${value} side.`
            : tookRight
              ? `Each set here now has the ${plan} from the left. Pick "Left, then right" again to get the right's back.`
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
