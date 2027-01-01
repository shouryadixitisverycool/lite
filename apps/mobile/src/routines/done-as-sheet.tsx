// How you do an exercise, from its menu in the routine editor.
import { type DoneAs, readDoneAs, type Uuid } from "@lite/core";
import { useEffect, useRef, useState } from "react";
import { View } from "react-native";
import { useAppStore } from "@/data/app-store";
import { BackTitle } from "@/ui/back-title";
import { Text, themedStyles, useColors } from "@/ui/theme";
import { announce } from "@/workout/announce";
import { DoneAsPicker } from "@/workout/done-as";
import { LinkRow } from "@/workout/link-row";
import { MenuSheet } from "@/workout/menu-sheet";
import { Body } from "@/workout/sides";
import { countsSides, doneAsFor } from "@/workout/sides-logic";
import { type DraftSet, keptLeft } from "./logic";

const NAMES: Record<DoneAs, string> = {
  once: "Both sides together",
  each: "The same on each side",
  leftRight: "Left, then right",
  left: "Left side only",
  right: "Right side only",
};

/** The saved answer, read each time the exercise's menu opens. Undefined until then. */
export function useDoneAs(exerciseId: Uuid | undefined): {
  doneAs: DoneAs | undefined;
  failed: boolean;
  retry: () => void;
} {
  const app = useAppStore();
  const [read, setRead] = useState<DoneAs | "failed">();
  const [tries, setTries] = useState(0);
  // A closing sheet keeps what it showed. One that opens starts over, because the answer may have changed.
  const [last, setLast] = useState(exerciseId);
  if (exerciseId !== last) {
    setLast(exerciseId);
    if (exerciseId) setRead(undefined);
  }
  // biome-ignore lint/correctness/useExhaustiveDependencies: another try reads it again.
  useEffect(() => {
    if (!exerciseId) return;
    let live = true;
    void app.store
      .read((db) => readDoneAs(db, { ownerId: app.ownerId, exerciseId }))
      .then(
        (doneAs) => live && setRead(doneAs),
        (e: unknown) => {
          console.warn("Couldn't read how you do it", e);
          if (live) setRead("failed");
        },
      );
    return () => {
      live = false;
    };
  }, [app, exerciseId, tries]);
  return {
    doneAs: read === "failed" ? undefined : read,
    failed: read === "failed",
    retry: () => {
      setRead(undefined);
      setTries((n) => n + 1);
    },
  };
}

/** The menu's row, with the answer and its picture. */
export function DoneAsRow({
  doneAs,
  failed,
  kind,
  onPress,
}: {
  /** Undefined while it loads. */
  doneAs: DoneAs | undefined;
  failed: boolean;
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
      value={
        value ? NAMES[value] : failed ? "Couldn't load it. Tap to retry" : null
      }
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
      onPress={() => (value || failed) && onPress()}
    />
  );
}

/** The question, over a routine you're editing. The plan behind it follows as you pick. */
export function DoneAsSheet({
  visible,
  name,
  kind,
  doneAs,
  sets,
  onChange,
  onBack,
  onClose,
}: {
  visible: boolean;
  name: string;
  kind: string;
  doneAs: DoneAs;
  /** The exercise's in this routine. */
  sets: readonly DraftSet[];
  onChange: (doneAs: DoneAs) => void;
  /** To the exercise's menu. */
  onBack: () => void;
  onClose: () => void;
}) {
  const value = doneAsFor(kind, doneAs);
  const line = planLine(value, kind, sets);
  // iOS has no live region, so a pick says it.
  const said = useRef(line);
  useEffect(() => {
    if (visible && said.current !== line) announce(line);
    said.current = line;
  }, [visible, line]);
  return (
    <MenuSheet visible={visible} onClose={onClose} onBack={onBack}>
      <BackTitle
        title={name}
        subtitle="Changes it everywhere, once you save this routine"
        back="the exercise's menu"
        onBack={onBack}
      />
      <DoneAsPicker
        value={value}
        kind={kind}
        // The plan can differ from the answer, and tapping the same one again leaves it.
        onChange={(next) => next !== value && onChange(next)}
      />
      <Text role="small" accessibilityLiveRegion="polite">
        {line}
      </Text>
    </MenuSheet>
  );
}

/** What the sets planned here look like. They can differ from the answer, because a routine keeps its own plan. */
function planLine(
  value: DoneAs,
  kind: string,
  sets: readonly DraftSet[],
): string {
  const own = sets.filter((s) => s.type !== "drop");
  const split = own.filter((s) => s.split).length;
  if (split > 0)
    return split === own.length
      ? "Each set here has a left and a right side."
      : "Some sets here have a left and a right side.";
  if (own.length === 0) return "Drop sets aren't split.";
  if (value === "leftRight")
    return "The sets here aren't split. Tap a set's number to split them.";
  if (keptLeft(own))
    return `Kept the left's ${countsSides(kind) ? "weight and reps" : "reps"}. Pick "Left, then right" to undo.`;
  return value === "left" || value === "right"
    ? `Each set here is for your ${value} side.`
    : "Each set here is for both sides.";
}

const useStyles = themedStyles(() => ({
  picture: {
    width: 32,
    height: 32,
    alignItems: "center",
    justifyContent: "center",
  },
}));
