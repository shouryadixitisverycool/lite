import {
  EQUIPMENT,
  type Equipment,
  type ExerciseItem,
  equipmentLabel,
  MUSCLES,
  type Muscle,
  muscleLabel,
} from "@lite/core";
import { Stack, useLocalSearchParams, useRouter } from "expo-router";
import {
  useCallback,
  useDeferredValue,
  useMemo,
  useRef,
  useState,
} from "react";
import { Alert, Keyboard, Platform, SectionList, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useAppStore } from "@/data/app-store";
import { writeLocal } from "@/data/write";
import { alertWorkoutFinished } from "@/exercises/alerts";
import {
  ChipRow,
  Divider,
  ExerciseRow,
  ListHeader,
  OptionChips,
} from "@/exercises/components";
import {
  isFiltering,
  NO_FILTER,
  type PickerFilter,
  type PickerSection,
  pickerSections,
} from "@/exercises/logic";
import { useExerciseCatalog } from "@/exercises/use-exercise-catalog";
import { Button } from "@/ui/button";
import { Chip } from "@/ui/chip";
import { Haptic } from "@/ui/haptic";
import { TextField } from "@/ui/text-field";
import { Text, themedStyles } from "@/ui/theme";
import { revealSet } from "@/workout/use-reveal-added";

type Panel = "muscle" | "equipment" | null;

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
  const [panel, setPanel] = useState<Panel>(null);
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
          setId: revealSet(app.newId()),
        }),
      ).then(
        (added) => {
          if (!added) {
            alertWorkoutFinished();
            router.dismissTo("/");
            return;
          }
          Haptic.confirm();
          router.back();
        },
        (e: unknown) => {
          adding.current = false;
          Alert.alert("Couldn't add the exercise", String(e));
        },
      );
    },
    [app, router, workoutId, openDetails],
  );
  const togglePanel = (next: Exclude<Panel, null>) => {
    // The keyboard would cover the lower chips.
    Keyboard.dismiss();
    setPanel(panel === next ? null : next);
  };
  const createNew = useCallback(() => {
    const name = filter.query.trim();
    const params: Record<string, string> = {};
    if (workoutId) params.workoutId = workoutId;
    if (name) params.name = name;
    router.push({ pathname: "/exercises/edit", params });
  }, [filter.query, router, workoutId]);

  const typed = filter.query.trim();
  const empty = sections.every((s) => s.data.length === 0);
  const filtering = isFiltering(filter) || filter.mine;
  const pickHint = workoutId ? "Adds it to the workout" : "Shows details";

  return (
    <View style={styles.screen}>
      <Stack.Screen
        options={{
          title: workoutId ? "Add exercise" : "Exercises",
          headerRight: () => (
            <View style={styles.headerAction}>
              <Button
                haptic="none"
                label="Custom"
                kind="plain"
                accessibilityLabel="New custom exercise"
                onPress={createNew}
              />
            </View>
          ),
        }}
      />
      <View style={styles.top}>
        <TextField
          value={filter.query}
          onChangeText={(text) => update({ query: text })}
          onClear={() => update({ query: "" })}
          placeholder={`Search ${libraryCount} exercises`}
          accessibilityLabel="Search exercises"
          autoCorrect={false}
          autoCapitalize="none"
          returnKeyType="search"
        />
        <ChipRow>
          <Chip
            label={filter.muscle ? muscleLabel(filter.muscle) : "Muscle"}
            trailingIcon={
              panel === "muscle" ? "keyboard_arrow_up" : "keyboard_arrow_down"
            }
            accessibilityLabel={`Muscle: ${filter.muscle ? muscleLabel(filter.muscle) : "Any"}`}
            accessibilityHint="Shows the muscle options"
            selected={filter.muscle !== null}
            onPress={() => togglePanel("muscle")}
          />
          <Chip
            label={
              filter.equipment ? equipmentLabel(filter.equipment) : "Equipment"
            }
            trailingIcon={
              panel === "equipment"
                ? "keyboard_arrow_up"
                : "keyboard_arrow_down"
            }
            accessibilityLabel={`Equipment: ${filter.equipment ? equipmentLabel(filter.equipment) : "Any"}`}
            accessibilityHint="Shows the equipment options"
            selected={filter.equipment !== null}
            onPress={() => togglePanel("equipment")}
          />
          <Chip
            label="Mine"
            accessibilityLabel="Only my custom exercises"
            selected={filter.mine}
            onPress={() => update({ mine: !filter.mine })}
          />
          {filtering && (
            <Button
              label="Clear"
              kind="plain"
              accessibilityLabel="Clear search and filters"
              onPress={() => {
                setFilter(NO_FILTER);
                setPanel(null);
              }}
            />
          )}
        </ChipRow>
        {panel === "muscle" && (
          <ChipRow>
            <OptionChips<Muscle>
              options={MUSCLES}
              value={filter.muscle as Muscle | null}
              label={muscleLabel}
              anyLabel="Any muscle"
              onChange={(muscle) => {
                update({ muscle });
                setPanel(null);
              }}
            />
          </ChipRow>
        )}
        {panel === "equipment" && (
          <ChipRow>
            <OptionChips<Equipment>
              options={EQUIPMENT}
              value={filter.equipment as Equipment | null}
              label={equipmentLabel}
              anyLabel="Any equipment"
              onChange={(equipment) => {
                update({ equipment });
                setPanel(null);
              }}
            />
          </ChipRow>
        )}
      </View>
      {catalog.ready && (
        <SectionList<ExerciseItem, PickerSection>
          // A new list per search. React can pause drawing the results halfway,
          // and SectionList would then mix the old rows with the new sections
          // and draw a section as an exercise.
          key={query.trim()}
          sections={sections}
          // SectionList prefixes the section key, so a recent exercise can also sit in "All exercises".
          keyExtractor={(item) => item.id}
          renderItem={({ item }) => (
            <ExerciseRow
              item={item}
              onPress={pick}
              onInfo={openDetails}
              pickHint={item.archived ? "Shows details" : pickHint}
            />
          )}
          ItemSeparatorComponent={Divider}
          renderSectionHeader={({ section }) =>
            section.data.length > 0 || section.key === "results" ? (
              <ListHeader title={section.title} />
            ) : null
          }
          stickySectionHeadersEnabled
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
          initialNumToRender={16}
          maxToRenderPerBatch={24}
          windowSize={11}
          contentContainerStyle={[styles.list, { paddingBottom: 32 + bottom }]}
          ListFooterComponent={
            <View style={styles.footer}>
              {empty && (
                <Text role="small">
                  {filter.mine && !isFiltering(filter)
                    ? "You haven't made any exercises yet."
                    : typed
                      ? `Nothing matches "${typed}".`
                      : "Nothing matches these filters."}
                </Text>
              )}
              <Button
                haptic="none"
                label={typed ? `Create "${typed}"` : "Create a custom exercise"}
                kind={empty ? "primary" : "secondary"}
                onPress={createNew}
              />
            </View>
          }
        />
      )}
    </View>
  );
}

const useStyles = themedStyles((c) => ({
  screen: { flex: 1, backgroundColor: c.background },
  // Lines the label up with the gutter. Android's header ignores taps on the 12
  // that stick out, so 60 leaves 48 to tap when the label is short.
  headerAction:
    Platform.OS === "android" ? { marginRight: -12, minWidth: 60 } : {},
  top: { paddingHorizontal: 16, paddingTop: 12, gap: 8 },
  list: { paddingHorizontal: 16 },
  footer: { paddingTop: 24, gap: 12 },
}));
