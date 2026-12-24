import type { RoutineFolderView, SetType, Uuid } from "@lite/core";
import { useEffect, useRef, useState } from "react";
import {
  AccessibilityInfo,
  ScrollView,
  type ScrollViewInstance,
  View,
} from "react-native";
import { Button } from "@/ui/button";
import { Chip } from "@/ui/chip";
import { Pressable } from "@/ui/pressable";
import { Text, themedStyles } from "@/ui/theme";
import { setNumber } from "@/workout/logic";
import { typeActions } from "@/workout/set-type";
import { SheetActions } from "./components";
import {
  type DraftExercise,
  type RoutineDraft,
  restLabel,
  restOptions,
  setTypeName,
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
      <Text style={styles.title} accessibilityRole="header">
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

export function SetTypeActions({
  exercise,
  setKey,
  name,
  canSplit,
  onPick,
  onSplit,
  onRemove,
  onClose,
}: {
  exercise: DraftExercise;
  setKey: string;
  name: string;
  /** Counted in reps. A drop set stays even all the same. */
  canSplit: boolean;
  onPick: (type: string) => void;
  /** For this set and the later ones. */
  onSplit: (split: boolean) => void;
  onRemove: () => void;
  onClose: () => void;
}) {
  const index = exercise.sets.findIndex((s) => s.key === setKey);
  const set = exercise.sets[index];
  if (!set) return null;
  const number = setNumber(
    exercise.sets.map((s) => s.type),
    index,
  );
  // The badge's own number, which leaves warm-ups out.
  const which = set.type === "normal" ? `set ${number}` : setTypeName(set.type);
  return (
    <SheetActions
      title={`${name} · ${which}`}
      onClose={onClose}
      actions={[
        ...typeActions(number, onPick, { current: set.type }),
        ...(canSplit && set.type !== "drop"
          ? [
              {
                label: set.split
                  ? "Join left and right"
                  : "Split left and right",
                onPress: () => onSplit(!set.split),
              },
            ]
          : []),
        { label: "Remove set", destructive: true, onPress: onRemove },
      ]}
    />
  );
}

/** The types to add a set of. */
export function AddSetActions({
  exercise,
  onPick,
  onClose,
}: {
  exercise: DraftExercise;
  onPick: (type: SetType) => void;
  onClose: () => void;
}) {
  const types = exercise.sets.map((s) => s.type);
  return (
    <SheetActions
      title="Add set"
      onClose={onClose}
      actions={typeActions(setNumber(types, types.length), onPick)}
    />
  );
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
  const [rowHeight, setRowHeight] = useState(0);
  // Two rows stay visible above the picked one.
  useEffect(() => {
    if (rowHeight > 0)
      list.current?.scrollTo({ y: Math.max(0, (index - 2) * rowHeight) });
  }, [index, rowHeight]);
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
      <Text style={styles.title} accessibilityRole="header">
        Reorder
      </Text>
      <ScrollView ref={list} style={styles.list}>
        {exercises.map((e, i) => {
          const selected = e.key === picked;
          return (
            <Pressable
              key={e.key}
              haptic="tick"
              feedback="dim"
              onLayout={
                i === 0
                  ? (ev) => setRowHeight(ev.nativeEvent.layout.height)
                  : undefined
              }
              onPress={() => setPicked(e.key)}
              accessibilityRole="button"
              accessibilityLabel={`${i + 1}, ${exerciseName(e.exerciseId)}`}
              accessibilityState={{ selected }}
              style={[styles.row, selected && styles.rowPicked]}
            >
              <Text style={styles.position}>{i + 1}</Text>
              <Text
                style={[styles.rowName, selected && styles.rowNamePicked]}
                numberOfLines={1}
              >
                {exerciseName(e.exerciseId)}
              </Text>
            </Pressable>
          );
        })}
      </ScrollView>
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
  form: { paddingHorizontal: 8, gap: 12 },
  title: { fontSize: 17, fontWeight: "700", padding: 4 },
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
