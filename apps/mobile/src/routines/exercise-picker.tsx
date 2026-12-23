import type { ExerciseItem, Uuid } from "@lite/core";
import { useRouter } from "expo-router";
import {
  useCallback,
  useDeferredValue,
  useMemo,
  useRef,
  useState,
} from "react";
import { Keyboard, SectionList, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
  ExerciseFilters,
  ExerciseRow,
  ListHeader,
} from "@/exercises/components";
import {
  NO_FILTER,
  type PickerFilter,
  type PickerSection,
  pickerSections,
} from "@/exercises/logic";
import type { ExerciseCatalog } from "@/exercises/use-exercise-catalog";
import { Pad, Screen } from "@/iron/kit";
import { Reading } from "@/iron/missing";
import { Haptic } from "@/ui/haptic";
import { Text, themedStyles } from "@/ui/theme";
import { plural } from "./logic";

/**
 * Picks exercises for a routine. It fills the editor screen rather than a
 * route, so the details screen can be pushed on top and come back with the
 * selection intact. Taps select in order; the numbers show the order they're
 * added in.
 */
export function RoutineExercisePicker({
  catalog,
  remaining,
  onAdd,
  onCancel,
}: {
  catalog: ExerciseCatalog;
  /** How many more the routine can take. */
  remaining: number;
  onAdd: (ids: Uuid[]) => void;
  onCancel: () => void;
}) {
  const styles = useStyles();
  const router = useRouter();
  const { bottom } = useSafeAreaInsets();
  const [filter, setFilter] = useState<PickerFilter>(NO_FILTER);
  const [picked, setPicked] = useState<readonly Uuid[]>([]);
  const query = useDeferredValue(filter.query);
  // Archived exercises can't go in a routine until they're unarchived, so
  // their section goes.
  const sections = useMemo(
    () =>
      pickerSections(
        catalog.items,
        { ...filter, query },
        catalog.recentIds,
      ).filter((s) => s.key !== "archived"),
    [catalog.items, catalog.recentIds, filter, query],
  );
  const full = picked.length >= remaining;

  // From the latest state, so two taps before a re-render select and unselect
  // rather than add the exercise twice.
  const toggle = useCallback(
    (item: ExerciseItem) => {
      setPicked((prev) => {
        if (prev.includes(item.id)) return prev.filter((id) => id !== item.id);
        if (prev.length >= remaining) return prev;
        return [...prev, item.id];
      });
      if (picked.includes(item.id)) Haptic.plateOff(0.2);
      else if (picked.length < remaining) Haptic.plateOn(0.2);
      else Haptic.stop();
    },
    [picked, remaining],
  );
  // The picker closes on Add; a second tap before it does must not add the selection again.
  const added = useRef(false);
  const openDetails = useCallback(
    (item: ExerciseItem) =>
      router.push({ pathname: "/exercises/[id]", params: { id: item.id } }),
    [router],
  );
  const empty = sections.every((s) => s.data.length === 0);

  return (
    <Screen title="Add" onBack={onCancel}>
      <ExerciseFilters
        filter={filter}
        count={catalog.items.filter((e) => !e.archived).length}
        onChange={(patch) => {
          if (patch.query === undefined) Keyboard.dismiss();
          setFilter((f) => ({ ...f, ...patch }));
        }}
        onClear={() => setFilter(NO_FILTER)}
      />
      {!catalog.ready && (
        <Reading
          what="exercises"
          error={catalog.error}
          onRetry={() => void catalog.refresh()}
        />
      )}
      {catalog.ready && (
        <SectionList<ExerciseItem, PickerSection>
          sections={sections}
          keyExtractor={(item) => item.id}
          extraData={picked}
          renderItem={({ item }) => {
            const order = picked.indexOf(item.id);
            return (
              <ExerciseRow
                item={item}
                order={order}
                onPress={toggle}
                onInfo={openDetails}
                pickHint={
                  order >= 0
                    ? `Selected, number ${order + 1}. Tap to unselect`
                    : full
                      ? "The routine is full"
                      : "Selects it"
                }
              />
            );
          }}
          renderSectionHeader={({ section }) =>
            section.data.length > 0 && section.key !== "results" ? (
              <ListHeader
                title={section.key === "all" ? "A–Z" : section.title}
              />
            ) : null
          }
          stickySectionHeadersEnabled={false}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
          showsVerticalScrollIndicator={false}
          initialNumToRender={14}
          maxToRenderPerBatch={16}
          windowSize={9}
          contentContainerStyle={styles.list}
          ListFooterComponent={
            empty ? <Text style={styles.none}>Nothing here</Text> : undefined
          }
        />
      )}
      <View style={[styles.foot, { paddingBottom: 14 + bottom }]}>
        <Pad
          kind="iron"
          tall
          glyph="plus"
          label={picked.length > 0 ? String(picked.length) : undefined}
          accessibilityLabel={
            picked.length === 0
              ? "Select exercises"
              : `Add ${plural(picked.length, "exercise")}`
          }
          disabled={picked.length === 0}
          onPress={() => {
            if (added.current) return;
            added.current = true;
            onAdd([...picked]);
          }}
        />
      </View>
    </Screen>
  );
}

const useStyles = themedStyles((c) => ({
  list: { paddingHorizontal: 20, paddingBottom: 24 },
  none: {
    fontSize: 24,
    color: c.muted,
    textAlign: "center",
    paddingTop: 24,
  },
  foot: { paddingHorizontal: 14, paddingTop: 8 },
}));
