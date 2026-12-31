// How you do an exercise, from its menu in the routine editor.
import { type DoneAs, readDoneAs, type Uuid } from "@lite/core";
import { useEffect, useState } from "react";
import { View } from "react-native";
import { useAppStore } from "@/data/app-store";
import { BackTitle } from "@/ui/back-title";
import { Text, themedStyles, useColors } from "@/ui/theme";
import { DoneAsPicker } from "@/workout/done-as";
import { LinkRow } from "@/workout/link-row";
import { MenuSheet } from "@/workout/menu-sheet";
import { Body } from "@/workout/sides";
import { countsSides, doneAsFor } from "@/workout/sides-logic";

const NAMES: Record<DoneAs, string> = {
  once: "Both sides together",
  each: "The same on each side",
  leftRight: "Left, then right",
  left: "Left side only",
  right: "Right side only",
};

/** The saved answer, read each time the exercise's menu opens. Undefined until then. */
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
        (e: unknown) => console.warn("Couldn't read how you do it", e),
      );
    return () => {
      live = false;
    };
  }, [app, exerciseId]);
  // A closing sheet keeps what it showed.
  return !exerciseId || read?.id === exerciseId ? read?.doneAs : undefined;
}

/** The menu's row, with the answer and its picture. */
export function DoneAsRow({
  doneAs,
  kind,
  onPress,
}: {
  /** Undefined while it loads. */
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
      onPress={() => value && onPress()}
    />
  );
}

/** The question, over a routine you're editing. The plan behind it follows as you pick. */
export function DoneAsSheet({
  visible,
  name,
  kind,
  doneAs,
  keptLeft,
  onChange,
  onBack,
  onClose,
}: {
  visible: boolean;
  name: string;
  kind: string;
  doneAs: DoneAs;
  /** Whether joining dropped numbers the right side had. */
  keptLeft: boolean;
  onChange: (doneAs: DoneAs) => void;
  /** To the exercise's menu. */
  onBack: () => void;
  onClose: () => void;
}) {
  const value = doneAsFor(kind, doneAs);
  const numbers = countsSides(kind) ? "weight and reps" : "reps";
  return (
    <MenuSheet visible={visible} onClose={onClose} onBack={onBack}>
      <BackTitle
        title={name}
        subtitle="Changes it everywhere, once you save this routine"
        back="the exercise's menu"
        onBack={onBack}
      />
      <DoneAsPicker value={value} kind={kind} onChange={onChange} />
      <Text role="small" accessibilityLiveRegion="polite">
        {value === "leftRight"
          ? "Each set here has a left and a right side."
          : keptLeft
            ? `Kept the left's ${numbers}. Pick "Left, then right" to undo.`
            : value === "left" || value === "right"
              ? `Each set here is for your ${value} side.`
              : "Each set here is for both sides."}
      </Text>
    </MenuSheet>
  );
}

const useStyles = themedStyles(() => ({
  picture: {
    width: 32,
    height: 32,
    alignItems: "center",
    justifyContent: "center",
  },
}));
