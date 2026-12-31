import {
  asHelp,
  changeAddedToHelp,
  changePlannedToHelp,
  type HelpChange,
  type PlannedHelpChange,
  readAddedWeightSets,
  readPlannedAddedWeight,
  resolveExercise,
  type SqlDatabase,
  type Uuid,
  undoAddedToHelp,
  undoPlannedToHelp,
  type WeightUnit,
} from "@lite/core";
import { useLocalSearchParams } from "expo-router";
import { memo, useCallback, useRef, useState } from "react";
import { FlatList, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useAppStore } from "@/data/app-store";
import { writeLocal } from "@/data/write";
import { closeOldHelp } from "@/exercises/old-help-offer";
import { useExerciseCatalog } from "@/exercises/use-exercise-catalog";
import {
  type LoggedSet,
  setValueLabel,
  spokenSetValue,
  whenLabel,
} from "@/friends/logic";
import { useSelfRead } from "@/history/use-self-read";
import { NOTHING_CHANGED, notifyFailure } from "@/settings/failure";
import { Button } from "@/ui/button";
import { Haptic } from "@/ui/haptic";
import { Icon } from "@/ui/icon";
import { FailedRead } from "@/ui/message-page";
import { Pressable } from "@/ui/pressable";
import { ScreenTitle } from "@/ui/screen-title";
import { useListEnd } from "@/ui/tab-room";
import { Text, themedStyles } from "@/ui/theme";

const setsWord = (n: number) => `${n} ${n === 1 ? "set" : "sets"}`;

interface Item {
  key: string;
  /** A routine or a workout. Its first row has the header. */
  group: string;
  header: string | null;
  set: LoggedSet;
  after: LoggedSet;
  /** Null for a logged set. */
  planned: PlannedHelpChange | null;
}

/** Planned sets first, since they decide the next workout, then the logged ones. */
async function readItems(
  db: SqlDatabase,
  target: { ownerId: Uuid; exerciseId: Uuid },
  nowMs: number,
): Promise<Item[]> {
  const planned = await readPlannedAddedWeight(db, target);
  const logged = await readAddedWeightSets(db, target);
  return [
    ...planned.map((p) => ({
      // With the plan in it, a tick goes when the routine changes under it.
      key: `${p.routineId}:${p.setNumber}:${p.plan}`,
      group: p.routineId,
      header: `Planned in ${p.routineName}`,
      set: p.set,
      after: { ...p.set, ...p.after },
      planned: p,
    })),
    ...logged.map(({ startedAt, set }) => ({
      key: set.id,
      group: startedAt,
      header: whenLabel(Date.parse(startedAt), nowMs),
      set,
      after: { ...set, ...asHelp(set) },
      planned: null,
    })),
  ];
}

/**
 * The sets of an assisted exercise that say added weight, planned in your routines or logged.
 * You tick the ones where it was help. Nothing starts ticked, since some of them may really have
 * had weight added.
 */
export default function OldHelpScreen() {
  const styles = useStyles();
  const end = useListEnd(40);
  const app = useAppStore();
  const { id } = useLocalSearchParams<{ id: string }>();
  const catalog = useExerciseCatalog();
  const { bottom } = useSafeAreaInsets();
  const target = { ownerId: app.ownerId, exerciseId: id };
  const read = useCallback(
    (db: SqlDatabase, nowMs: number) =>
      readItems(db, { ownerId: app.ownerId, exerciseId: id }, nowMs),
    [app.ownerId, id],
  );
  const { data, failure, refresh } = useSelfRead(
    read,
    "Couldn't load your sets",
    { failsOnPage: true },
  );
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set());
  const [logged, setLogged] = useState<readonly HelpChange[]>([]);
  const [planned, setPlanned] = useState<readonly PlannedHelpChange[]>([]);
  const changed = logged.length + planned.length;
  const [busy, setBusy] = useState(false);
  // Set synchronously, so a second tap before the re-render can't write twice.
  const inFlight = useRef(false);

  const toggle = useCallback(
    (key: string) =>
      setTicked((before) => {
        const after = new Set(before);
        if (!after.delete(key)) after.add(key);
        return after;
      }),
    [],
  );

  const sets = data ?? [];
  // Sync can take a ticked set away.
  const picked = sets.filter((s) => ticked.has(s.key));
  const pinned = picked.length > 0 || changed > 0;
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
      notifyFailure("Couldn't save", e, NOTHING_CHANGED);
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  };
  const change = () =>
    run(async () => {
      const plans = picked.flatMap((s) => s.planned ?? []);
      const setIds = picked.filter((s) => !s.planned).map((s) => s.key);
      const done = await writeLocal(app, async (tx) => ({
        planned: await changePlannedToHelp(tx, app.writer, target, plans),
        logged: await changeAddedToHelp(tx, app.writer, app.db, {
          ...target,
          setIds,
        }),
      }));
      setPlanned((before) => [...before, ...done.planned]);
      setLogged((before) => [...before, ...done.logged]);
      setTicked(new Set());
      // You've answered, so the exercise stops asking.
      await closeOldHelp(app.ownerId, id).catch(() => {});
    });
  const undo = () =>
    run(async () => {
      await writeLocal(app, async (tx) => {
        await undoPlannedToHelp(tx, app.writer, target, planned);
        await undoAddedToHelp(tx, app.writer, app.db, {
          ...target,
          changes: logged,
        });
      });
      setPlanned([]);
      setLogged([]);
    });

  const name = resolveExercise(id, catalog.customById)?.name;
  const header = <ScreenTitle title="Was it help?" />;
  if (failure)
    return (
      <>
        {header}
        <FailedRead {...failure} />
      </>
    );
  return (
    <View style={styles.flex}>
      {header}
      <FlatList
        data={sets}
        keyExtractor={(s) => s.key}
        contentContainerStyle={[styles.list, !pinned && end]}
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
                  setTicked(new Set(all ? [] : sets.map((s) => s.key)))
                }
              />
            )}
          </View>
        }
        renderItem={({ item, index }) => (
          <Row
            item={item}
            first={sets[index - 1]?.group !== item.group}
            unit={app.weightUnit}
            on={ticked.has(item.key)}
            onToggle={toggle}
          />
        )}
      />
      {pinned && (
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
                {setsWord(changed)} changed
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
  first,
  unit,
  on,
  onToggle,
}: {
  item: Item;
  /** False when the row above is from the same routine or workout. */
  first: boolean;
  unit: WeightUnit;
  on: boolean;
  onToggle: (key: string) => void;
}) {
  const styles = useStyles();
  const { set, after, header } = item;
  return (
    <>
      {first && header !== null && (
        <Text role="small" style={styles.when} accessibilityRole="header">
          {header}
        </Text>
      )}
      <Pressable
        feedback="dim"
        haptic="tick"
        onPress={() => onToggle(item.key)}
        accessibilityRole="checkbox"
        accessibilityState={{ checked: on }}
        accessibilityLabel={`${item.planned ? "Planned, " : ""}${spokenSetValue(set, unit)}, becomes ${spokenSetValue(after, unit)}`}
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
