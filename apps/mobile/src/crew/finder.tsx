// Finding a lift by touching where it works. Your body on top is the filter,
// the list below is what's left. Used by the picker, the routine editor and
// the leaderboard.
import {
  EQUIPMENT,
  type ExerciseItem,
  equipmentLabel,
  MUSCLES,
  muscleLabel,
  type Uuid,
} from "@lite/core";
import { type ReactNode, useDeferredValue, useMemo, useState } from "react";
import { FlatList, Keyboard, ScrollView, StyleSheet, View } from "react-native";
import {
  isFiltering,
  NO_FILTER,
  type PickerFilter,
  pickerSections,
  splitName,
} from "@/exercises/logic";
import type { ExerciseCatalog } from "@/exercises/use-exercise-catalog";
import type { CameraSpec, FigureSpec } from "@/stage/engine";
import { BodyTouch, Follow, stage } from "@/stage/stage";
import { Haptic } from "@/ui/haptic";
import { Icon } from "@/ui/icon";
import { Bar, Field, Key, Sheet, T, Token, useRoom } from "@/ui/kit";
import { useCrew } from "./crew-store";
import { COLD, heatForExercise, muscleIndex } from "./heat";
import { Place } from "./place";
import { BodyRow } from "./rows";
import { TurnHint } from "./turn-hint";

const CAMERA: CameraSpec = {
  at: [0, 0.88, 0],
  height: 2.12,
  width: 1.2,
  pitch: 0.08,
};

export function Finder({
  catalog,
  startMuscle,
  onPick,
  onInfo,
  onCreate,
  onBack,
  picked,
  limit,
  verb,
  dock,
}: {
  catalog: ExerciseCatalog;
  startMuscle?: string | null | undefined;
  onPick: (item: ExerciseItem) => void;
  /** Its own page, when picking does something else. */
  onInfo?: ((item: ExerciseItem) => void) | undefined;
  onCreate?: ((name: string) => void) | undefined;
  onBack?: (() => void) | undefined;
  /** Lifts chosen so far, in order, when choosing several. */
  picked?: readonly Uuid[] | undefined;
  limit?: number | undefined;
  /** What a tap does, for screen readers. */
  verb: string;
  dock?: ReactNode;
}) {
  const { me } = useCrew();
  const [filter, setFilter] = useState<PickerFilter>({
    ...NO_FILTER,
    muscle: startMuscle ?? null,
  });
  const [typing, setTyping] = useState(false);
  const [names, setNames] = useState(false);
  const [turned, setTurned] = useState(false);
  const query = useDeferredValue(filter.query);
  const update = (patch: Partial<PickerFilter>) =>
    setFilter((f) => ({ ...f, ...patch }));
  const rows = useMemo(() => {
    const seen = new Set<Uuid>();
    // Recent lifts lead, then the rest, each once.
    return pickerSections(
      catalog.items,
      { ...filter, query },
      catalog.recentIds,
    )
      .filter((s) => !(picked && s.key === "archived"))
      .flatMap((s) => s.data)
      .filter((e) => !seen.has(e.id) && seen.add(e.id));
  }, [catalog.items, catalog.recentIds, filter, query, picked]);
  const recent = useMemo(() => new Set(catalog.recentIds), [catalog.recentIds]);

  const muscle = filter.muscle;
  const figures = useMemo<FigureSpec[]>(() => {
    const heat = [...COLD];
    if (muscle) heat[muscleIndex(muscle)] = 0.9;
    return [
      {
        id: me.id,
        person: me,
        at: [0, 0],
        heat,
        map: true,
        select: muscle ? muscleIndex(muscle) : -1,
      },
    ];
  }, [me, muscle]);
  const touch = (m: number) => {
    const next = MUSCLES[m];
    if (!next) return;
    Haptic.touch();
    stage.pump(me.id, [m], 0.7);
    update({ muscle: muscle === next ? null : next });
  };
  const typed = filter.query.trim();
  const small = typing || typed !== "";
  return (
    <>
      <Place
        person={me}
        figures={figures}
        camera={CAMERA}
        open={small ? 0.2 : 0.47}
        onBack={onBack}
        touch={
          <BodyTouch
            id={me.id}
            style={styles.fill}
            label="Pick a muscle"
            valueText={muscle ? muscleLabel(muscle) : "Any"}
            onMuscle={touch}
            onSide={() => setTurned(true)}
            onStep={(d) =>
              touch(
                ((muscle
                  ? muscleIndex(muscle)
                  : d === 1
                    ? -1
                    : MUSCLES.length) +
                  d +
                  MUSCLES.length) %
                  MUSCLES.length,
              )
            }
          />
        }
        over={
          !turned && !small ? (
            <Follow id={me.id} point="feet" dy={-10} width={60}>
              <TurnHint />
            </Follow>
          ) : null
        }
        top={
          <>
            <Key
              icon="person"
              label={
                muscle
                  ? `Muscle: ${muscleLabel(muscle)}. Pick by name`
                  : "Pick a muscle by name"
              }
              onPress={() => setNames(true)}
            />
            {onCreate && (
              <Key
                icon="plus"
                label="New exercise"
                onPress={() => onCreate(typed)}
              />
            )}
          </>
        }
        dock={dock}
        list={(opening, bottom) => (
          <View style={styles.fill}>
            {opening}
            <Panel>
              <Field
                label="Search"
                icon="search"
                value={filter.query}
                onChangeText={(q) => update({ query: q })}
                onFocus={() => setTyping(true)}
                onBlur={() => setTyping(false)}
                autoCorrect={false}
                autoCapitalize="none"
                returnKeyType="search"
                right={
                  isFiltering(filter) || filter.mine ? (
                    <Key
                      icon="close"
                      size={44}
                      tone="bare"
                      label="Clear search and filters"
                      onPress={() => {
                        setFilter(NO_FILTER);
                        Keyboard.dismiss();
                      }}
                    />
                  ) : null
                }
              />
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                keyboardShouldPersistTaps="handled"
                style={styles.tokens}
                contentContainerStyle={styles.tokensIn}
              >
                {muscle && (
                  <Token
                    label={muscleLabel(muscle)}
                    icon="close"
                    spoken={`${muscleLabel(muscle)}. Clear`}
                    selected
                    onPress={() => update({ muscle: null })}
                  />
                )}
                <Token
                  label="Mine"
                  role="checkbox"
                  spoken="Only exercises you made"
                  selected={filter.mine}
                  onPress={() => update({ mine: !filter.mine })}
                />
                {EQUIPMENT.map((e) => (
                  <Token
                    key={e}
                    role="checkbox"
                    label={equipmentLabel(e)}
                    selected={filter.equipment === e}
                    onPress={() =>
                      update({ equipment: filter.equipment === e ? null : e })
                    }
                  />
                ))}
              </ScrollView>
              {catalog.ready && (
                <FlatList
                  data={rows}
                  extraData={picked}
                  keyExtractor={(e) => e.id}
                  keyboardShouldPersistTaps="handled"
                  keyboardDismissMode="on-drag"
                  showsVerticalScrollIndicator={false}
                  initialNumToRender={8}
                  windowSize={7}
                  contentContainerStyle={{ paddingBottom: bottom }}
                  ListEmptyComponent={
                    <View style={styles.none}>
                      <T as="title">{typed ? `No "${typed}"` : "None"}</T>
                      {onCreate && (
                        <Bar
                          icon="plus"
                          label={typed ? "Make it" : "New"}
                          spoken={
                            typed ? `Create ${typed}` : "Create an exercise"
                          }
                          onPress={() => onCreate(typed)}
                        />
                      )}
                    </View>
                  }
                  renderItem={({ item }) => {
                    const n = picked?.indexOf(item.id) ?? -1;
                    const full =
                      picked !== undefined &&
                      limit !== undefined &&
                      picked.length >= limit &&
                      n < 0;
                    const { title, detail } = splitName(
                      item.name,
                      item.equipment ? equipmentLabel(item.equipment) : null,
                    );
                    return (
                      <BodyRow
                        person={me}
                        heat={heatForExercise(item)}
                        crop
                        size={54}
                        title={title}
                        sub={[
                          detail,
                          item.source === "custom" ? "yours" : null,
                          item.archived ? "archived" : null,
                        ]
                          .filter(Boolean)
                          .join("  ")}
                        label={`${item.name}${n >= 0 ? `, chosen, number ${n + 1}` : ""}, ${item.primaryMuscles.map(muscleLabel).join(", ")}${recent.has(item.id) ? ", recent" : ""}`}
                        hint={full ? "The routine is full" : verb}
                        onPress={() => onPick(item)}
                        right={
                          <View style={styles.right}>
                            {picked ? (
                              <Order n={n} />
                            ) : recent.has(item.id) && !muscle && !typed ? (
                              <Recent />
                            ) : null}
                            {onInfo && (
                              <Key
                                icon="how"
                                size={44}
                                tone="bare"
                                label={`About ${item.name}`}
                                onPress={() => onInfo(item)}
                              />
                            )}
                          </View>
                        }
                      />
                    );
                  }}
                />
              )}
            </Panel>
          </View>
        )}
      />
      <MuscleNames
        visible={names}
        onClose={() => setNames(false)}
        chosen={muscle ? [muscle] : []}
        onPick={(m) => {
          setNames(false);
          update({ muscle: muscle === m ? null : m });
        }}
      />
    </>
  );
}

function Panel({ children }: { children: ReactNode }) {
  const room = useRoom();
  return (
    <View style={[styles.panel, { backgroundColor: room.floor }]}>
      {children}
    </View>
  );
}
function Recent() {
  const room = useRoom();
  return <Icon name="clock" size={18} color={room.soft} />;
}
function Order({ n }: { n: number }) {
  const room = useRoom();
  return (
    <View
      style={[
        styles.order,
        {
          backgroundColor: n >= 0 ? room.solid : "transparent",
          borderColor: n >= 0 ? room.solid : room.soft,
        },
      ]}
    >
      {n >= 0 && (
        <T as="num" tone="onSolid">
          {n + 1}
        </T>
      )}
    </View>
  );
}

/** Every muscle as a word, for anyone who'd rather not aim at a body. */
export function MuscleNames({
  visible,
  onClose,
  chosen,
  helping = [],
  onPick,
}: {
  visible: boolean;
  onClose: () => void;
  chosen: readonly string[];
  helping?: readonly string[] | undefined;
  onPick: (m: string) => void;
}) {
  return (
    <Sheet visible={visible} onClose={onClose}>
      <View style={styles.names}>
        {MUSCLES.map((m) => (
          <Token
            key={m}
            label={`${muscleLabel(m)}${helping.includes(m) ? " ½" : ""}`}
            role="checkbox"
            spoken={`${muscleLabel(m)}${helping.includes(m) ? ", helps" : ""}`}
            selected={chosen.includes(m) || helping.includes(m)}
            onPress={() => onPick(m)}
          />
        ))}
      </View>
    </Sheet>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  panel: { flex: 1, paddingHorizontal: 18, paddingTop: 14, gap: 10 },
  tokens: { flexGrow: 0, flexShrink: 0, minHeight: 44, marginHorizontal: -18 },
  tokensIn: { gap: 8, paddingHorizontal: 18 },
  none: { gap: 14, paddingVertical: 18 },
  right: { flexDirection: "row", alignItems: "center", gap: 2 },
  order: {
    width: 34,
    height: 34,
    borderRadius: 17,
    borderWidth: 2.5,
    alignItems: "center",
    justifyContent: "center",
  },
  names: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
});
