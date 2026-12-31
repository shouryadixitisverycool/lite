import type { RoutineFolderView, Uuid } from "@lite/core";
import { useEffect, useRef, useState } from "react";
import { AccessibilityInfo, type ScrollViewInstance, View } from "react-native";
import { SheetScroll } from "@/ui/bottom-sheet";
import { Button } from "@/ui/button";
import { Chip } from "@/ui/chip";
import { Haptic } from "@/ui/haptic";
import { useLargeText } from "@/ui/large-text";
import { Pressable } from "@/ui/pressable";
import { Text, themedStyles } from "@/ui/theme";
import { setNumber } from "@/workout/logic";
import type { SetMenuContent } from "@/workout/set-menu";
import { typeActions } from "@/workout/set-type";
import { SheetActions } from "./components";
import {
  addSetOfType,
  changeSetType,
  type DraftExercise,
  type RoutineDraft,
  removeSet,
  restLabel,
  restOptions,
  setTypeName,
  splitSets,
} from "./logic";

/** The routine's folder, or a new one. */
export function FolderActions({
  folders,
  folderId,
  onPick,
  onCreate,
  onClose,
}: {
  folders: readonly Pick<RoutineFolderView, "id" | "name">[];
  folderId: Uuid | null;
  onPick: (id: Uuid | null) => void;
  onCreate: () => void;
  onClose: () => void;
}) {
  return (
    <SheetActions
      title="Folder"
      onClose={onClose}
      actions={[
        {
          label: "No folder",
          selected: folderId === null,
          onPress: () => onPick(null),
        },
        ...folders.map((f) => ({
          key: f.id,
          label: f.name,
          selected: folderId === f.id,
          onPress: () => onPick(f.id),
        })),
        { label: "New folder", onPress: onCreate },
      ]}
    />
  );
}

/** An exercise's rest. Every choice is on screen, so nothing scrolls sideways. */
export function RestForm({
  exercise,
  onPick,
  onClose,
}: {
  exercise: DraftExercise;
  onPick: (seconds: number | null) => void;
  onClose: () => void;
}) {
  const styles = useStyles();
  return (
    <View style={styles.form}>
      <Text role="heading" accessibilityRole="header">
        Rest
      </Text>
      <View style={styles.chips}>
        {restOptions(exercise.restSeconds).map((r) => (
          <Chip
            key={r ?? "default"}
            label={restLabel(r)}
            accessibilityLabel={
              r === null ? "Default rest" : `Rest ${restLabel(r)}`
            }
            selected={exercise.restSeconds === r}
            onPress={() => onPick(r)}
          />
        ))}
      </View>
      <Button label="Cancel" kind="plain" onPress={onClose} />
    </View>
  );
}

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
            onPress: () => onSets(splitSets(sets, setKey, !set.split)),
          }
        : null,
    remove: {
      label: "Remove set",
      onPress: () => onSets(removeSet(sets, setKey)),
    },
  };
}

/**
 * Moves exercises with two buttons that stay under the thumb, so moving one
 * five places is five taps in the same spot. Tapping a name picks it.
 */
export function ReorderForm({
  exercises,
  initialKey,
  exerciseName,
  onMove,
  onClose,
}: {
  exercises: RoutineDraft["exercises"];
  initialKey: string;
  exerciseName: (id: Uuid) => string;
  onMove: (key: string, by: -1 | 1) => void;
  onClose: () => void;
}) {
  const styles = useStyles();
  const [picked, setPicked] = useState(initialKey);
  const index = exercises.findIndex((e) => e.key === picked);
  const list = useRef<ScrollViewInstance>(null);
  const large = useLargeText();
  // By exercise. With large text a long name takes more lines.
  const [heights, setHeights] = useState<Record<string, number>>({});
  // Two rows stay visible above the picked one.
  const top = exercises
    .slice(0, Math.max(0, index - 2))
    .reduce((y, e) => y + (heights[e.key] ?? 0), 0);
  useEffect(() => {
    list.current?.scrollTo({ y: top });
  }, [top]);
  const step = (by: -1 | 1) => {
    const e = exercises[index];
    if (!e) return;
    onMove(e.key, by);
    AccessibilityInfo.announceForAccessibility(
      `${exerciseName(e.exerciseId)}, ${index + 1 + by} of ${exercises.length}`,
    );
  };
  return (
    <View style={[styles.form, styles.shrink]}>
      <Text role="heading" accessibilityRole="header">
        Reorder
      </Text>
      <SheetScroll ref={list} style={styles.list}>
        {exercises.map((e, i) => {
          const selected = e.key === picked;
          return (
            <Pressable
              key={e.key}
              haptic="tick"
              feedback="dim"
              onLayout={(ev) => {
                const { height } = ev.nativeEvent.layout;
                setHeights((h) =>
                  h[e.key] === height ? h : { ...h, [e.key]: height },
                );
              }}
              onPress={() => setPicked(e.key)}
              accessibilityRole="button"
              accessibilityLabel={`${i + 1}, ${exerciseName(e.exerciseId)}`}
              accessibilityState={{ selected }}
              style={[styles.row, selected && styles.rowPicked]}
            >
              <Text style={styles.position}>{i + 1}</Text>
              <Text
                style={[styles.rowName, selected && styles.rowNamePicked]}
                numberOfLines={large ? undefined : 1}
              >
                {exerciseName(e.exerciseId)}
              </Text>
            </Pressable>
          );
        })}
      </SheetScroll>
      <View style={styles.buttons}>
        <View style={styles.grow}>
          <Button
            label="Up"
            haptic="tick"
            accessibilityLabel="Move up"
            disabled={index <= 0}
            onPress={() => step(-1)}
          />
        </View>
        <View style={styles.grow}>
          <Button
            label="Down"
            haptic="tick"
            accessibilityLabel="Move down"
            disabled={index < 0 || index === exercises.length - 1}
            onPress={() => step(1)}
          />
        </View>
      </View>
      <Button label="Done" kind="primary" onPress={onClose} />
    </View>
  );
}

const useStyles = themedStyles((c) => ({
  form: { gap: 12 },
  // 12 apart, so the chips' 48 touch areas don't overlap.
  chips: { flexDirection: "row", flexWrap: "wrap", gap: 12 },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    minHeight: 48,
    paddingHorizontal: 12,
    borderRadius: 8,
  },
  rowPicked: { backgroundColor: c.secondary },
  position: { minWidth: 20, fontSize: 14, color: c.muted },
  rowName: { flex: 1, fontSize: 16 },
  rowNamePicked: { fontWeight: "700" },
  buttons: { flexDirection: "row", gap: 8 },
  grow: { flex: 1 },
  shrink: { flexShrink: 1 },
  // Takes what the title and buttons leave of the sheet.
  list: { flexGrow: 0, flexShrink: 1 },
}));
