import type { ExerciseItem } from "@lite/core";
import { useLocalSearchParams, useRouter } from "expo-router";
import {
  useCallback,
  useDeferredValue,
  useMemo,
  useRef,
  useState,
} from "react";
import { Keyboard, SectionList, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useAppStore } from "@/data/app-store";
import { writeLocal } from "@/data/write";
import { alertWorkoutFinished } from "@/exercises/alerts";
import {
  ExerciseFilters,
  ExerciseRow,
  ListHeader,
} from "@/exercises/components";
import {
  isFiltering,
  NO_FILTER,
  type PickerFilter,
  type PickerSection,
  pickerSections,
} from "@/exercises/logic";
import { useExerciseCatalog } from "@/exercises/use-exercise-catalog";
import { IconButton, Pad, Screen } from "@/iron/kit";
import { Reading } from "@/iron/missing";
import { useStage } from "@/iron/use-stage";
import { notify } from "@/settings/confirm";
import { Haptic } from "@/ui/haptic";
import { Text, themedStyles } from "@/ui/theme";

/**
 * The exercise picker. With `workoutId` it adds the tapped exercise to that
 * workout and closes. Without, it browses the library and opens details, which
 * is where custom exercises are edited and archived.
 */
export default function ExercisePickerScreen() {
  const styles = useStyles();
  const app = useAppStore();
  const router = useRouter();
  const { workoutId } = useLocalSearchParams<{ workoutId?: string }>();
  const catalog = useExerciseCatalog();
  const [filter, setFilter] = useState<PickerFilter>(NO_FILTER);
  useStage();
  const adding = useRef(false);
  const { bottom } = useSafeAreaInsets();
  // Typing stays responsive while 900 rows re-rank behind it.
  const query = useDeferredValue(filter.query);

  const sections = useMemo(
    () =>
      pickerSections(catalog.items, { ...filter, query }, catalog.recentIds),
    [catalog.items, catalog.recentIds, filter, query],
  );
  const libraryCount = useMemo(
    () => catalog.items.filter((e) => !e.archived).length,
    [catalog.items],
  );
  const update = (patch: Partial<PickerFilter>) =>
    setFilter((f) => ({ ...f, ...patch }));

  const openDetails = useCallback(
    (item: ExerciseItem) =>
      router.push({
        pathname: "/exercises/[id]",
        params: workoutId ? { id: item.id, workoutId } : { id: item.id },
      }),
    [router, workoutId],
  );
  const pick = useCallback(
    (item: ExerciseItem) => {
      // Archived ones can't go in a workout until they're unarchived, which the details screen offers.
      if (!workoutId || item.archived) return openDetails(item);
      if (adding.current) return;
      adding.current = true;
      writeLocal(app, (tx) =>
        app.actions.addExercise(tx, workoutId, item.id, {
          entryId: app.newId(),
          setId: app.newId(),
        }),
      ).then(
        (added) => {
          if (!added) {
            alertWorkoutFinished();
            router.dismissTo("/");
            return;
          }
          Haptic.plateOn(0.4);
          router.back();
        },
        (e: unknown) => {
          adding.current = false;
          notify("Couldn't add the exercise", String(e));
        },
      );
    },
    [app, router, workoutId, openDetails],
  );
  const createNew = useCallback(() => {
    const name = filter.query.trim();
    const params: Record<string, string> = {};
    if (workoutId) params.workoutId = workoutId;
    if (name) params.name = name;
    router.push({ pathname: "/exercises/edit", params });
  }, [filter.query, router, workoutId]);

  const typed = filter.query.trim();
  const empty = sections.every((s) => s.data.length === 0);
  const pickHint = workoutId ? "Adds it to the workout" : "Shows its progress";

  return (
    <Screen
      title={workoutId ? "Add" : "Exercises"}
      onBack="auto"
      right={
        <IconButton
          glyph="plus"
          label="New custom exercise"
          onPress={createNew}
        />
      }
    >
      <ExerciseFilters
        filter={filter}
        count={libraryCount}
        onChange={(patch) => {
          // The keyboard would cover the list the filter just changed.
          if (patch.query === undefined) Keyboard.dismiss();
          update(patch);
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
          // SectionList prefixes the section key, so a recent exercise can also sit in "All exercises".
          keyExtractor={(item) => item.id}
          renderItem={({ item }) => (
            <ExerciseRow
              item={item}
              onPress={pick}
              onInfo={workoutId ? openDetails : undefined}
              pickHint={item.archived ? "Shows its progress" : pickHint}
            />
          )}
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
          contentContainerStyle={[styles.list, { paddingBottom: 32 + bottom }]}
          ListFooterComponent={
            empty || isFiltering(filter) ? (
              <View style={styles.footer}>
                {empty && (
                  <Text style={styles.none}>
                    {typed ? `No "${typed}"` : "Nothing here"}
                  </Text>
                )}
                <Pad
                  glyph="plus"
                  label={typed || "New"}
                  kind={empty ? "iron" : "steel"}
                  accessibilityLabel={
                    typed ? `Create "${typed}"` : "Create a custom exercise"
                  }
                  onPress={createNew}
                />
              </View>
            ) : undefined
          }
        />
      )}
    </Screen>
  );
}

const useStyles = themedStyles((c) => ({
  list: { paddingHorizontal: 20 },
  footer: { paddingTop: 20, gap: 14 },
  none: { fontSize: 24, color: c.muted, textAlign: "center" },
}));
