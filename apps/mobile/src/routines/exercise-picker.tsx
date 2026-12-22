import type { ExerciseItem, Uuid } from "@lite/core";
import { useRouter } from "expo-router";
import { useCallback, useRef, useState } from "react";
import { View } from "react-native";
import { Library } from "@/exercises/library";
import type { ExerciseCatalog } from "@/exercises/use-exercise-catalog";
import { Key } from "@/space/key";
import { Haptic } from "@/ui/haptic";
import { themedStyles } from "@/ui/theme";
import { plural } from "./logic";

/**
 * Picks exercises for a routine. It fills the editor rather than being a
 * route, so the details can open on top and come back with the picks intact.
 * The numbers show the order they're added in.
 */
export function RoutineExercisePicker({
  catalog,
  remaining,
  onAdd,
}: {
  catalog: ExerciseCatalog;
  /** How many more the routine can take. */
  remaining: number;
  onAdd: (ids: Uuid[]) => void;
}) {
  const styles = useStyles();
  const router = useRouter();
  const [picked, setPicked] = useState<readonly Uuid[]>([]);
  // From the latest state, so two taps before a re-render select and
  // unselect rather than add the exercise twice.
  const toggle = useCallback(
    (item: ExerciseItem) => {
      if (picked.includes(item.id)) Haptic.tick();
      else if (picked.length < remaining) Haptic.lift();
      else Haptic.wall();
      setPicked((prev) => {
        if (prev.includes(item.id)) return prev.filter((id) => id !== item.id);
        if (prev.length >= remaining) return prev;
        return [...prev, item.id];
      });
    },
    [picked, remaining],
  );
  // The picker closes on Add; a second tap before it does must not add again.
  const added = useRef(false);
  return (
    <Library
      catalog={catalog}
      picked={picked}
      // Archived exercises can't go in a routine until they're unarchived.
      allowArchived={false}
      hint={picked.length >= remaining ? "The routine is full" : "Selects it"}
      onPick={toggle}
      onInfo={(item) =>
        router.push({ pathname: "/exercises/[id]", params: { id: item.id } })
      }
      footer={
        picked.length > 0 ? (
          <View style={styles.add}>
            <Key
              wide
              tone="ink"
              size={60}
              glyph="plus"
              label={String(picked.length)}
              a11y={`Add ${plural(picked.length, "exercise")}`}
              onPress={() => {
                if (added.current) return;
                added.current = true;
                onAdd([...picked]);
              }}
            />
          </View>
        ) : null
      }
    />
  );
}

const useStyles = themedStyles(() => ({
  add: { flexDirection: "row", paddingLeft: 84, paddingRight: 14 },
}));
