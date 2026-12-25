import {
  type AddedWeightSet,
  asHelp,
  changeAddedToHelp,
  type HelpChange,
  readAddedWeightSets,
  resolveExercise,
  type SqlDatabase,
  type Uuid,
  undoAddedToHelp,
  type WeightUnit,
} from "@lite/core";
import { Stack, useLocalSearchParams } from "expo-router";
import { memo, useCallback, useRef, useState } from "react";
import { Alert, FlatList, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useAppStore } from "@/data/app-store";
import { writeLocal } from "@/data/write";
import { closeOldHelp } from "@/exercises/old-help-offer";
import { useExerciseCatalog } from "@/exercises/use-exercise-catalog";
import { setValueLabel, spokenSetValue, whenLabel } from "@/friends/logic";
import { useSelfRead } from "@/history/use-self-read";
import { Button } from "@/ui/button";
import { Haptic } from "@/ui/haptic";
import { Icon } from "@/ui/icon";
import { Pressable } from "@/ui/pressable";
import { Text, themedStyles } from "@/ui/theme";

const setsWord = (n: number) => `${n} ${n === 1 ? "set" : "sets"}`;

/**
 * Your old sets of an assisted exercise that say added weight. You tick the ones where it was
 * help. Nothing starts ticked, since some of them may really have had weight added.
 */
export default function OldHelpScreen() {
  const styles = useStyles();
  const app = useAppStore();
  const { id } = useLocalSearchParams<{ id: string }>();
  const catalog = useExerciseCatalog();
  const { bottom } = useSafeAreaInsets();
  const target = { ownerId: app.ownerId, exerciseId: id };
  const read = useCallback(
    (db: SqlDatabase) =>
      readAddedWeightSets(db, { ownerId: app.ownerId, exerciseId: id }),
    [app.ownerId, id],
  );
  const { data, nowMs, refresh } = useSelfRead(read, "Couldn't load your sets");
  const [ticked, setTicked] = useState<ReadonlySet<Uuid>>(new Set());
  const [changes, setChanges] = useState<readonly HelpChange[]>([]);
  const [busy, setBusy] = useState(false);
  // Set synchronously, so a second tap before the re-render can't write twice.
  const inFlight = useRef(false);

  const toggle = useCallback(
    (setId: Uuid) =>
      setTicked((before) => {
        const after = new Set(before);
        if (!after.delete(setId)) after.add(setId);
        return after;
      }),
    [],
  );

  const sets = data ?? [];
  // Sync can take a ticked set away.
  const picked = sets.filter((s) => ticked.has(s.set.id)).map((s) => s.set.id);
  const all = sets.length > 0 && picked.length === sets.length;

  const run = async (write: () => Promise<void>) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    try {
      await write();
      Haptic.confirm();
      await refresh();
    } catch (e) {
      Alert.alert("Couldn't save", String(e));
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  };
  const change = () =>
    run(async () => {
      const done = await writeLocal(app, (tx) =>
        changeAddedToHelp(tx, app.writer, app.db, {
          ...target,
          setIds: picked,
        }),
      );
      setChanges((before) => [...before, ...done]);
      setTicked(new Set());
      // You've answered, so the exercise stops asking.
      await closeOldHelp(app.ownerId, id).catch(() => {});
    });
  const undo = () =>
    run(async () => {
      await writeLocal(app, (tx) =>
        undoAddedToHelp(tx, app.writer, app.db, { ...target, changes }),
      );
      setChanges([]);
    });

  const name = resolveExercise(id, catalog.customById)?.name;
  return (
    <View style={styles.flex}>
      <Stack.Screen options={{ title: "Was it help?" }} />
      <FlatList
        data={sets}
        keyExtractor={(s) => s.set.id}
        contentContainerStyle={styles.list}
        ListHeaderComponent={
          <View style={styles.head}>
            <View style={styles.flexible}>
              {name !== undefined && (
                <Text role="heading" accessibilityRole="header">
                  {name}
                </Text>
              )}
              {data !== undefined && (
                <Text role="small">
                  {sets.length > 0
                    ? "Tick the sets where the weight was help."
                    : "No sets with added weight."}
                </Text>
              )}
            </View>
            {sets.length > 1 && (
              <Button
                label={all ? "None" : "All"}
                accessibilityLabel={all ? "Untick all sets" : "Tick all sets"}
                kind="plain"
                disabled={busy}
                onPress={() =>
                  setTicked(new Set(all ? [] : sets.map((s) => s.set.id)))
                }
              />
            )}
          </View>
        }
        renderItem={({ item, index }) => (
          <Row
            item={item}
            when={
              sets[index - 1]?.startedAt === item.startedAt
                ? null
                : whenLabel(Date.parse(item.startedAt), nowMs)
            }
            unit={app.weightUnit}
            on={ticked.has(item.set.id)}
            onToggle={toggle}
          />
        )}
      />
      {(picked.length > 0 || changes.length > 0) && (
        <View style={[styles.bar, { paddingBottom: 16 + bottom }]}>
          {picked.length > 0 ? (
            <Button
              haptic="none"
              label={`Change ${setsWord(picked.length)} to help`}
              kind="primary"
              busy={busy}
              onPress={change}
            />
          ) : (
            <View style={styles.done}>
              <Text style={styles.flexible} accessibilityLiveRegion="polite">
                {setsWord(changes.length)} changed
              </Text>
              <Button haptic="none" label="Undo" busy={busy} onPress={undo} />
            </View>
          )}
        </View>
      )}
    </View>
  );
}

/** One set as it is, and under it as it would be. */
const Row = memo(function Row({
  item,
  when,
  unit,
  on,
  onToggle,
}: {
  item: AddedWeightSet;
  /** Null when the row above is from the same workout. */
  when: string | null;
  unit: WeightUnit;
  on: boolean;
  onToggle: (setId: Uuid) => void;
}) {
  const styles = useStyles();
  const { set } = item;
  const after = { ...set, ...asHelp(set) };
  return (
    <>
      {when !== null && (
        <Text role="small" style={styles.when} accessibilityRole="header">
          {when}
        </Text>
      )}
      <Pressable
        feedback="dim"
        haptic="tick"
        onPress={() => onToggle(set.id)}
        accessibilityRole="checkbox"
        accessibilityState={{ checked: on }}
        accessibilityLabel={`${spokenSetValue(set, unit)}, becomes ${spokenSetValue(after, unit)}`}
        style={styles.row}
      >
        <View style={[styles.box, on && styles.boxOn]}>
          {on && <Icon name="check" color="onPrimary" />}
        </View>
        <View style={styles.flexible}>
          <Text style={on && styles.old}>{setValueLabel(set, unit)}</Text>
          <View style={styles.after}>
            <Icon name="arrow_forward" color="muted" />
            <Text style={[styles.flexible, on ? styles.strong : styles.muted]}>
              {setValueLabel(after, unit)}
            </Text>
          </View>
        </View>
      </Pressable>
    </>
  );
});

const useStyles = themedStyles((c) => ({
  flex: { flex: 1, backgroundColor: c.background },
  flexible: { flex: 1 },
  list: { padding: 16, paddingBottom: 40 },
  head: { flexDirection: "row", alignItems: "center", gap: 8 },
  when: { paddingTop: 20, paddingBottom: 4 },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 16,
    minHeight: 64,
    paddingVertical: 8,
  },
  box: {
    width: 28,
    height: 28,
    borderRadius: 8,
    borderWidth: 2,
    borderColor: c.muted,
    alignItems: "center",
    justifyContent: "center",
  },
  boxOn: { backgroundColor: c.primary, borderColor: c.primary },
  after: { flexDirection: "row", alignItems: "center", gap: 6 },
  old: { color: c.muted, textDecorationLine: "line-through" },
  muted: { color: c.muted },
  strong: { fontWeight: "600" },
  bar: { paddingHorizontal: 16, paddingTop: 8 },
  done: { flexDirection: "row", alignItems: "center", gap: 12 },
}));
