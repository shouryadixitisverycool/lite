import {
  EQUIPMENT,
  type ExerciseItem,
  equipmentLabel,
  MUSCLES,
  muscleLabel,
} from "@lite/core";
import {
  type ComponentRef,
  memo,
  type ReactNode,
  useDeferredValue,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  FlatList,
  Keyboard,
  KeyboardAvoidingView,
  Pressable,
  ScrollView,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useSatelliteRoom } from "@/scene/satellite";
import { Field } from "@/space/field";
import { Glyph } from "@/space/glyph";
import { Key } from "@/space/key";
import { GROUPS, HUES, type MuscleGroup, muscleGroup } from "@/space/muscles";
import { growFrom } from "@/space/origin";
import { Fault, Unread } from "@/space/page";
import { Haptic } from "@/ui/haptic";
import { Text, themedStyles, useColors } from "@/ui/theme";
import {
  exerciseA11yLabel,
  exerciseSubtitle,
  isFiltering,
  NO_FILTER,
  type PickerFilter,
  pickerSections,
} from "./logic";
import type { ExerciseCatalog } from "./use-exercise-catalog";

type Row =
  | { kind: "head"; key: string; title: string }
  | { kind: "item"; key: string; item: ExerciseItem };

const GROUP_NAMES: Record<MuscleGroup, string> = {
  legs: "Legs",
  back: "Back",
  chest: "Chest",
  shoulders: "Shoulders",
  arms: "Arms",
  core: "Core",
  other: "Other",
};

/**
 * Every exercise, with search and filters at the thumb instead of the top.
 * The colour bar is the muscle groups: tap one, then a single muscle inside it.
 */
export function Library({
  catalog,
  onPick,
  onInfo,
  picked,
  allowArchived = true,
  hint,
  onCreate,
  footer,
}: {
  catalog: ExerciseCatalog;
  onPick: (item: ExerciseItem) => void;
  /** A separate way to the details, when a tap picks instead. */
  onInfo?: ((item: ExerciseItem) => void) | undefined;
  /** Chosen ids in order, for picking several. */
  picked?: readonly string[] | undefined;
  allowArchived?: boolean;
  /** What a tap does, for screen readers. */
  hint: string;
  onCreate?: ((name: string) => void) | undefined;
  footer?: ReactNode;
}) {
  const styles = useStyles();
  const c = useColors();
  const { top, bottom } = useSafeAreaInsets();
  const room = useSatelliteRoom();
  const [filter, setFilter] = useState<PickerFilter>(NO_FILTER);
  const [group, setGroup] = useState<MuscleGroup | null>(null);
  const [gear, setGear] = useState(false);
  // Typing stays responsive while 900 rows re-rank behind it.
  const query = useDeferredValue(filter.query);
  const update = (patch: Partial<PickerFilter>) =>
    setFilter((f) => ({ ...f, ...patch }));

  const rows = useMemo<Row[]>(() => {
    // A colour means what it mainly works. One muscle also finds what helps.
    const inGroup = (e: ExerciseItem) =>
      group === null ||
      filter.muscle !== null ||
      muscleGroup(e.primaryMuscles) === group;
    return pickerSections(
      catalog.items,
      { ...filter, query },
      catalog.recentIds,
    )
      .filter((s) => allowArchived || s.key !== "archived")
      .flatMap((s) => {
        const data = s.data.filter(inGroup);
        if (data.length === 0) return [];
        const head: Row[] =
          s.key === "recent" || s.key === "archived"
            ? [{ kind: "head", key: s.key, title: s.title }]
            : s.key === "all"
              ? [{ kind: "head", key: s.key, title: "A to Z" }]
              : [];
        return [
          ...head,
          ...data.map((item) => ({
            kind: "item" as const,
            key: `${s.key}:${item.id}`,
            item,
          })),
        ];
      });
  }, [catalog.items, catalog.recentIds, filter, query, group, allowArchived]);

  const typed = filter.query.trim();
  const filtering = isFiltering(filter) || filter.mine || group !== null;
  const muscles = group
    ? MUSCLES.filter((m) => muscleGroup([m]) === group)
    : [];
  const count = rows.reduce((n, r) => n + (r.kind === "item" ? 1 : 0), 0);

  return (
    <KeyboardAvoidingView style={styles.root} behavior="padding">
      {catalog.failure && (
        <View style={[styles.unread, { paddingTop: top }]}>
          <Unread
            failure={catalog.failure}
            onRetry={() => void catalog.refresh()}
          />
        </View>
      )}
      {catalog.ready && (
        <FlatList
          data={rows}
          extraData={picked}
          keyExtractor={(r) => r.key}
          renderItem={({ item: r }) =>
            r.kind === "head" ? (
              <Text style={styles.head} accessibilityRole="header">
                {r.title}
              </Text>
            ) : (
              <ExerciseLine
                item={r.item}
                order={picked ? picked.indexOf(r.item.id) : -1}
                hint={r.item.archived ? "Shows details" : hint}
                onPick={onPick}
                onInfo={onInfo}
              />
            )
          }
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
          initialNumToRender={14}
          maxToRenderPerBatch={20}
          windowSize={9}
          contentContainerStyle={{
            paddingTop: top + 8,
            paddingHorizontal: 20,
            paddingBottom: 24,
          }}
          ListEmptyComponent={
            <View style={styles.none}>
              <Fault text={typed ? `No "${typed}"` : "No match"} />
            </View>
          }
          ListFooterComponent={
            onCreate ? (
              <View style={styles.create}>
                <Key
                  wide
                  glyph="plus"
                  label={typed || "New"}
                  a11y={typed ? `Create ${typed}` : "Create a custom exercise"}
                  tone={count === 0 ? "ink" : "plain"}
                  onPress={() => onCreate(typed)}
                />
              </View>
            ) : undefined
          }
        />
      )}
      <View style={[styles.tray, { paddingBottom: bottom + 14 }]}>
        {(muscles.length > 1 || gear) && (
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            keyboardShouldPersistTaps="handled"
            contentContainerStyle={styles.options}
          >
            {gear
              ? EQUIPMENT.map((e) => (
                  <Option
                    key={e}
                    label={equipmentLabel(e)}
                    on={filter.equipment === e}
                    onPress={() =>
                      update({ equipment: filter.equipment === e ? null : e })
                    }
                  />
                ))
              : muscles.map((m) => (
                  <Option
                    key={m}
                    label={muscleLabel(m)}
                    on={filter.muscle === m}
                    onPress={() =>
                      update({ muscle: filter.muscle === m ? null : m })
                    }
                  />
                ))}
          </ScrollView>
        )}
        <View style={styles.groups}>
          {GROUPS.filter((g) => g !== "other").map((g) => {
            const on = group === g;
            return (
              <Pressable
                key={g}
                onPress={() => {
                  Haptic.click();
                  Keyboard.dismiss();
                  setGear(false);
                  setGroup(on ? null : g);
                  update({ muscle: null });
                }}
                accessibilityRole="button"
                accessibilityLabel={GROUP_NAMES[g]}
                accessibilityState={{ selected: on }}
                style={[
                  styles.group,
                  { backgroundColor: HUES[g].front },
                  on && styles.groupOn,
                  group !== null && !on && styles.groupOff,
                ]}
              >
                <Text style={styles.groupText} maxFontSizeMultiplier={1}>
                  {g === "shoulders" ? "Delts" : GROUP_NAMES[g]}
                </Text>
              </Pressable>
            );
          })}
        </View>
        <View style={[styles.bar, { paddingRight: 14 + room }]}>
          <View style={styles.search}>
            <Field
              label="Search exercises"
              placeholder=""
              value={filter.query}
              onChangeText={(t) => update({ query: t })}
              autoCapitalize="none"
              returnKeyType="search"
              size={24}
              right={
                filtering ? (
                  <Pressable
                    onPress={() => {
                      Haptic.tick();
                      setFilter(NO_FILTER);
                      setGroup(null);
                      setGear(false);
                    }}
                    hitSlop={12}
                    accessibilityRole="button"
                    accessibilityLabel="Clear search and filters"
                  >
                    <Glyph name="close" size={20} />
                  </Pressable>
                ) : (
                  <Glyph name="search" size={24} color={c.muted} />
                )
              }
            />
          </View>
          <Key
            size={48}
            glyph="person"
            selected={filter.mine}
            a11y="Only my exercises"
            onPress={() => update({ mine: !filter.mine })}
          />
          <Key
            size={48}
            label={filter.equipment ? "1" : "Kit"}
            selected={gear || filter.equipment !== null}
            a11y={`Equipment: ${filter.equipment ? equipmentLabel(filter.equipment) : "any"}`}
            onPress={() => {
              Keyboard.dismiss();
              setGear((g) => !g);
            }}
          />
        </View>
        {footer}
      </View>
    </KeyboardAvoidingView>
  );
}

function Option({
  label,
  on,
  onPress,
}: {
  label: string;
  on: boolean;
  onPress: () => void;
}) {
  return (
    <Key size={42} label={label} selected={on} onPress={onPress} a11y={label} />
  );
}

const ExerciseLine = memo(function ExerciseLine({
  item,
  order,
  hint,
  onPick,
  onInfo,
}: {
  item: ExerciseItem;
  order: number;
  hint: string;
  onPick: (item: ExerciseItem) => void;
  onInfo: ((item: ExerciseItem) => void) | undefined;
}) {
  const styles = useStyles();
  const c = useColors();
  const ref = useRef<ComponentRef<typeof View>>(null);
  const hue = HUES[muscleGroup(item.primaryMuscles)];
  return (
    <View style={styles.line}>
      <Pressable
        ref={ref}
        onPress={() => growFrom(ref, () => onPick(item))}
        accessibilityRole="button"
        accessibilityLabel={exerciseA11yLabel(item)}
        accessibilityHint={
          order >= 0 ? `Selected, number ${order + 1}. Tap to unselect` : hint
        }
        accessibilityState={{ selected: order >= 0 }}
        style={({ pressed }) => [styles.main, pressed && { opacity: 0.5 }]}
      >
        <View
          style={[
            styles.block,
            { backgroundColor: order >= 0 ? c.primary : hue.front },
          ]}
        >
          {order >= 0 && <Text style={styles.order}>{order + 1}</Text>}
        </View>
        <View style={styles.words}>
          <Text style={styles.name} numberOfLines={2}>
            {item.name}
          </Text>
          <Text style={styles.sub} numberOfLines={1}>
            {exerciseSubtitle(item)}
          </Text>
        </View>
        {item.source === "custom" && (
          <Glyph name="person" size={18} color={c.muted} />
        )}
      </Pressable>
      {onInfo && (
        <Pressable
          onPress={() => growFrom(ref, () => onInfo(item))}
          accessibilityRole="button"
          accessibilityLabel={`Details for ${item.name}`}
          style={styles.info}
        >
          <Glyph name="info" size={22} color={c.muted} />
        </Pressable>
      )}
    </View>
  );
});

const useStyles = themedStyles((c) => ({
  root: { flex: 1 },
  head: { fontSize: 20, fontWeight: "600", color: c.muted, paddingTop: 16 },
  unread: { flex: 1, paddingHorizontal: 20 },
  none: { paddingVertical: 40, alignItems: "center" },
  create: { flexDirection: "row", paddingTop: 20 },
  line: { flexDirection: "row", alignItems: "center" },
  main: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: 14,
    minHeight: 64,
    paddingVertical: 6,
  },
  block: {
    width: 26,
    height: 40,
    alignItems: "center",
    justifyContent: "center",
  },
  order: { fontSize: 20, fontWeight: "800", color: c.onPrimary },
  words: { flex: 1 },
  name: { fontSize: 23, lineHeight: 25, fontWeight: "600" },
  sub: { fontSize: 17, lineHeight: 20, color: c.muted },
  info: {
    width: 52,
    height: 56,
    alignItems: "center",
    justifyContent: "center",
  },
  tray: { backgroundColor: c.floor, paddingTop: 10, gap: 10 },
  options: { gap: 8, paddingHorizontal: 14 },
  groups: { flexDirection: "row", gap: 4, paddingHorizontal: 14 },
  group: {
    flex: 1,
    height: 40,
    alignItems: "center",
    justifyContent: "center",
  },
  groupOn: { height: 48, marginTop: -8 },
  groupOff: { opacity: 0.4 },
  groupText: { fontSize: 17, fontWeight: "600", color: "#13232C" },
  // Leaves the corner for the way out.
  bar: {
    flexDirection: "row",
    alignItems: "flex-end",
    gap: 8,
    paddingLeft: 84,
  },
  search: { flex: 1 },
}));
