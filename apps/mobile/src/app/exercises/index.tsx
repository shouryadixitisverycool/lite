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
import { Keyboard, Pressable, SectionList, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useAppStore } from "@/data/app-store";
import { writeLocal } from "@/data/write";
import { alertWorkoutFinished } from "@/exercises/alerts";
import {
  ChipGroup,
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
import { Alert } from "@/ui/alert";
import { Button } from "@/ui/button";
import { Chip } from "@/ui/chip";
import { Haptic } from "@/ui/haptic";
import { TextField } from "@/ui/text-field";
import { Text, themedStyles } from "@/ui/theme";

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
          setId: app.newId(),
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
          headerRight: () => <NewButton onPress={createNew} />,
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
        <View style={styles.filterRow}>
          <Chip
            label={`${filter.muscle ? muscleLabel(filter.muscle) : "Muscle"} ${panel === "muscle" ? "▴" : "▾"}`}
            accessibilityLabel={`Muscle: ${filter.muscle ? muscleLabel(filter.muscle) : "Any"}`}
            accessibilityHint="Shows the muscle options"
            selected={filter.muscle !== null}
            onPress={() => togglePanel("muscle")}
          />
          <Chip
            label={`${filter.equipment ? equipmentLabel(filter.equipment) : "Equipment"} ${panel === "equipment" ? "▴" : "▾"}`}
            accessibilityLabel={`Equipment: ${filter.equipment ? equipmentLabel(filter.equipment) : "Any"}`}
            accessibilityHint="Shows the equipment options"
            selected={filter.equipment !== null}
            onPress={() => togglePanel("equipment")}
          />
          <Chip
            label="Custom"
            accessibilityLabel="Only my custom exercises"
            selected={filter.mine}
            onPress={() => update({ mine: !filter.mine })}
          />
          {filtering && (
            <Pressable
              onPress={() => {
                setFilter(NO_FILTER);
                setPanel(null);
              }}
              hitSlop={8}
              accessibilityRole="button"
              accessibilityLabel="Clear search and filters"
              style={styles.clearAll}
            >
              <Text style={styles.clearAllText}>Clear</Text>
            </Pressable>
          )}
        </View>
        {panel === "muscle" && (
          <ChipGroup>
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
          </ChipGroup>
        )}
        {panel === "equipment" && (
          <ChipGroup>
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
          </ChipGroup>
        )}
      </View>
      {catalog.ready && (
        <SectionList<ExerciseItem, PickerSection>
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
                <Text style={styles.emptyText}>
                  {filter.mine && !isFiltering(filter)
                    ? "You haven't made any exercises yet."
                    : typed
                      ? `Nothing matches "${typed}".`
                      : "Nothing matches these filters."}
                </Text>
              )}
              <Button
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

function NewButton({ onPress }: { onPress: () => void }) {
  const styles = useStyles();
  return (
    <Pressable
      onPress={onPress}
      hitSlop={8}
      accessibilityRole="button"
      accessibilityLabel="New custom exercise"
    >
      <Text style={styles.headerAction}>New</Text>
    </Pressable>
  );
}

const useStyles = themedStyles((c) => ({
  screen: { flex: 1, backgroundColor: c.background },
  top: { paddingHorizontal: 16, paddingTop: 12, paddingBottom: 4, gap: 12 },
  filterRow: {
    flexDirection: "row",
    alignItems: "center",
    flexWrap: "wrap",
    gap: 8,
  },
  clearAll: { minHeight: 36, justifyContent: "center", paddingHorizontal: 6 },
  clearAllText: { fontSize: 14, fontWeight: "600", color: c.primary },
  list: { paddingHorizontal: 16, paddingBottom: 32 },
  footer: { paddingTop: 16, gap: 12, alignItems: "center" },
  emptyText: { fontSize: 15, color: c.muted, textAlign: "center" },
  headerAction: { color: c.primary, fontSize: 16, fontWeight: "600" },
}));
