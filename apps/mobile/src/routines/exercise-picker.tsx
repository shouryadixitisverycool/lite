import {
  EQUIPMENT,
  type Equipment,
  type ExerciseItem,
  equipmentLabel,
  MUSCLES,
  type Muscle,
  muscleLabel,
  type Uuid,
} from "@lite/core";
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
  ChipGroup,
  ExerciseRow,
  ListHeader,
  OptionChips,
} from "@/exercises/components";
import {
  NO_FILTER,
  type PickerFilter,
  type PickerSection,
  pickerSections,
} from "@/exercises/logic";
import type { ExerciseCatalog } from "@/exercises/use-exercise-catalog";
import { Button } from "@/ui/button";
import { Chip } from "@/ui/chip";
import { Haptic } from "@/ui/haptic";
import { useTextScale } from "@/ui/large-text";
import { Pressable } from "@/ui/pressable";
import { TextField } from "@/ui/text-field";
import { Text, themedStyles } from "@/ui/theme";
import { plural } from "./logic";

type Panel = "muscle" | "equipment" | null;

/**
 * Picks exercises for a routine. It fills the editor screen rather than a
 * modal, so the info button can push the details screen on top and come back with the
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
  // The number in it grows with the text.
  const size = CHECK * useTextScale();
  const box = { width: size, height: size };
  const router = useRouter();
  const { bottom } = useSafeAreaInsets();
  const [filter, setFilter] = useState<PickerFilter>(NO_FILTER);
  const [panel, setPanel] = useState<Panel>(null);
  const [picked, setPicked] = useState<readonly Uuid[]>([]);
  const query = useDeferredValue(filter.query);
  // Archived exercises can't go in a routine until they're unarchived, so
  // their section goes; the empty message then counts what's really listed.
  const sections = useMemo(
    () =>
      pickerSections(
        catalog.items,
        { ...filter, query },
        catalog.recentIds,
      ).filter((s) => s.key !== "archived"),
    [catalog.items, catalog.recentIds, filter, query],
  );
  const update = (patch: Partial<PickerFilter>) =>
    setFilter((f) => ({ ...f, ...patch }));
  const full = picked.length >= remaining;

  // From the latest state, so two taps before a re-render (the row and its
  // circle, say) select and unselect rather than add the exercise twice.
  const toggle = useCallback(
    (item: ExerciseItem) => {
      setPicked((prev) => {
        if (prev.includes(item.id)) return prev.filter((id) => id !== item.id);
        if (prev.length >= remaining) return prev;
        return [...prev, item.id];
      });
      if (!picked.includes(item.id) && picked.length >= remaining)
        Haptic.reject();
      else Haptic.tick();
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
  const togglePanel = (next: Exclude<Panel, null>) => {
    Keyboard.dismiss();
    setPanel(panel === next ? null : next);
  };
  const typed = filter.query.trim();
  const empty = sections.every((s) => s.data.length === 0);

  return (
    <View style={styles.screen}>
      <View style={styles.top}>
        <TextField
          value={filter.query}
          onChangeText={(text) => update({ query: text })}
          onClear={() => update({ query: "" })}
          placeholder="Search exercises"
          accessibilityLabel="Search exercises"
          autoCorrect={false}
          autoCapitalize="none"
          returnKeyType="search"
        />
        <View style={styles.filterRow}>
          <Chip
            label={filter.muscle ? muscleLabel(filter.muscle) : "Muscle"}
            trailingIcon={
              panel === "muscle" ? "keyboard_arrow_up" : "keyboard_arrow_down"
            }
            accessibilityLabel={`Muscle: ${filter.muscle ? muscleLabel(filter.muscle) : "Any"}`}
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
            selected={filter.equipment !== null}
            onPress={() => togglePanel("equipment")}
          />
          <Chip
            label="Mine"
            accessibilityLabel="Mine, only my custom exercises"
            selected={filter.mine}
            onPress={() => update({ mine: !filter.mine })}
          />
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
          // A new list per search, for the same reason as in app/exercises/index.tsx.
          key={query.trim()}
          sections={sections}
          keyExtractor={(item) => item.id}
          extraData={picked}
          renderItem={({ item }) => {
            const order = picked.indexOf(item.id);
            return (
              <View style={styles.row}>
                {/* Taps on the circle select too. Screen readers use the row, whose hint says the state. */}
                <Pressable
                  onPress={() => toggle(item)}
                  hitSlop={8}
                  accessible={false}
                  importantForAccessibility="no-hide-descendants"
                  accessibilityElementsHidden
                  style={[styles.check, box, order >= 0 && styles.checkOn]}
                >
                  {order >= 0 && (
                    <Text style={styles.checkText}>{order + 1}</Text>
                  )}
                </Pressable>
                <View style={styles.rowMain}>
                  <ExerciseRow
                    item={item}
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
                </View>
              </View>
            );
          }}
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
          contentContainerStyle={styles.list}
          ListFooterComponent={
            empty ? (
              <Text style={styles.emptyText}>
                {typed
                  ? `Nothing matches "${typed}".`
                  : "Nothing matches these filters."}
              </Text>
            ) : undefined
          }
        />
      )}
      <View style={[styles.footer, { paddingBottom: 12 + bottom }]}>
        <Button label="Cancel" kind="plain" onPress={onCancel} />
        <View style={styles.grow}>
          <Button
            haptic="none"
            label={
              picked.length === 0
                ? "Select exercises"
                : `Add ${plural(picked.length, "exercise")}`
            }
            kind="primary"
            disabled={picked.length === 0}
            onPress={() => {
              if (added.current) return;
              added.current = true;
              onAdd([...picked]);
            }}
          />
        </View>
      </View>
    </View>
  );
}

const CHECK = 26;

const useStyles = themedStyles((c) => ({
  screen: { flex: 1, backgroundColor: c.background },
  top: { paddingHorizontal: 16, paddingTop: 12, paddingBottom: 4, gap: 12 },
  filterRow: {
    flexDirection: "row",
    alignItems: "center",
    flexWrap: "wrap",
    gap: 8,
  },
  list: { paddingHorizontal: 16, paddingBottom: 24 },
  row: { flexDirection: "row", alignItems: "center", gap: 10 },
  rowMain: { flex: 1 },
  check: {
    borderRadius: 8,
    borderWidth: 2,
    borderColor: c.secondary,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 6,
  },
  checkOn: { backgroundColor: c.primary, borderColor: c.primary },
  checkText: { fontSize: 13, fontWeight: "800", color: c.onPrimary },
  emptyText: {
    color: c.muted,
    textAlign: "center",
    paddingTop: 24,
  },
  footer: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 16,
    paddingTop: 12,
    borderTopWidth: 1,
    borderTopColor: c.secondary,
    backgroundColor: c.background,
  },
  grow: { flex: 1 },
}));
