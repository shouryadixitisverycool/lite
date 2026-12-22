import type { WeightUnit } from "@lite/core";
import { useEffect, useReducer } from "react";
import { Pressable, View } from "react-native";
import { volumeLabel } from "@/friends/stats";
import { workoutClock } from "@/history/logic";
import { equipmentGlyph, Glyph } from "@/iron/glyph";
import { IconButton, Pad, Slide } from "@/iron/kit";
import { Pegs } from "@/iron/pegs";
import { Reorder } from "@/iron/reorder";
import { Sheet } from "@/iron/sheet";
import { Text, themedStyles, useColors } from "@/ui/theme";
import { type Drafts, NotesInput, TitleInput } from "./components";
import { cleanNotes } from "./edits";
import { hintFor } from "./logic";
import type { EntryView, WorkoutView } from "./read-workout";

const ROW = 64;

/** Elapsed time, ticking each second. Its own component, so only it re-renders. */
export function WorkoutClock({ startedAt }: { startedAt: string }) {
  const styles = useStyles();
  const [, tick] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    const t = setInterval(tick, 1000);
    return () => clearInterval(t);
  }, []);
  const label = workoutClock(Date.parse(startedAt), Date.now());
  return (
    <Text
      style={styles.clock}
      accessibilityLabel={`Elapsed ${label}`}
      // Reading it out every second would drown the screen reader.
      accessibilityLiveRegion="none"
    >
      {label}
    </Text>
  );
}

/** The whole session on one drawer: name it, put exercises in order, throw one out, finish. */
export function Overview({
  visible,
  onClose,
  view,
  unit,
  done,
  total,
  volumeG,
  drafts,
  exerciseOf,
  onTitle,
  onNotes,
  onPick,
  onMove,
  onRemove,
  onAdd,
  onFinish,
  onDiscard,
}: {
  visible: boolean;
  onClose: () => void;
  view: WorkoutView;
  unit: WeightUnit;
  done: number;
  total: number;
  volumeG: number;
  drafts: Drafts;
  exerciseOf: (entry: EntryView) => { name: string; equipment: string | null };
  onTitle: (title: string) => Promise<boolean>;
  onNotes: (notes: string | null) => Promise<boolean>;
  onPick: (entry: EntryView) => void;
  onMove: (from: number, to: number) => void;
  onRemove: (entry: EntryView) => void;
  onAdd: () => void;
  onFinish: () => void;
  onDiscard: () => void;
}) {
  const styles = useStyles();
  const c = useColors();
  return (
    <Sheet visible={visible} onClose={onClose}>
      <TitleInput value={view.title} drafts={drafts} onCommit={onTitle} />
      <View style={styles.stats}>
        <WorkoutClock startedAt={view.startedAt} />
        <Text
          style={styles.stat}
          accessibilityLabel={`${done} of ${total} sets done`}
        >
          {done}/{total}
        </Text>
        {volumeG > 0 && (
          <Text style={styles.stat}>{volumeLabel(volumeG, unit)}</Text>
        )}
      </View>
      <Reorder
        items={view.entries}
        keyOf={(e) => e.id}
        nameOf={(e) => exerciseOf(e).name}
        rowHeight={ROW}
        onMove={onMove}
        render={(entry) => {
          const { name, equipment } = exerciseOf(entry);
          const left = entry.sets.filter((s) => s.completedAt === null).length;
          return (
            <Slide
              left={{
                glyph: "trash",
                onGo: () => onRemove(entry),
              }}
            >
              <Pressable
                onPress={() => onPick(entry)}
                accessibilityRole="button"
                accessibilityLabel={`${name}, ${entry.sets.length - left} of ${entry.sets.length} sets done`}
                accessibilityActions={[
                  { name: "remove", label: `Remove ${name}` },
                ]}
                onAccessibilityAction={() => onRemove(entry)}
                style={styles.row}
              >
                <Glyph
                  name={equipmentGlyph(equipment)}
                  size={26}
                  color={left === 0 ? c.muted : c.text}
                />
                <Text
                  style={[styles.name, left === 0 && styles.finished]}
                  numberOfLines={2}
                >
                  {name}
                </Text>
                <Pegs
                  height={44}
                  unit={unit}
                  pegs={[
                    entry.sets
                      .map((s, i) => ({ s, hint: hintFor(i, entry.lastTime) }))
                      .filter(({ s }) => s.completedAt !== null)
                      .map(({ s }) => ({
                        weightG: s.weightG,
                        reps: s.reps,
                        pr: s.prKinds.length > 0,
                      })),
                  ]}
                />
              </Pressable>
            </Slide>
          );
        }}
      />
      <Pad glyph="plus" accessibilityLabel="Add exercise" onPress={onAdd} />
      <NotesInput
        value={view.notes ?? ""}
        placeholder="Notes"
        label="Workout notes"
        drafts={drafts}
        onCommit={(text) => onNotes(cleanNotes(text))}
      />
      <View style={styles.ends}>
        <IconButton
          glyph="trash"
          label="Discard workout"
          tone="error"
          onPress={onDiscard}
        />
        <Pad
          style={styles.flex}
          kind="iron"
          tall
          glyph="flag"
          label="Finish"
          accessibilityLabel="Finish workout"
          onPress={onFinish}
        />
      </View>
    </Sheet>
  );
}

const useStyles = themedStyles((c) => ({
  flex: { flex: 1 },
  stats: { flexDirection: "row", gap: 20, alignItems: "baseline" },
  clock: { fontSize: 24, fontWeight: "800" },
  stat: { fontSize: 24, color: c.muted },
  row: {
    height: ROW - 6,
    paddingHorizontal: 10,
    borderRadius: 8,
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    backgroundColor: c.surface,
  },
  name: { flex: 1, fontSize: 20, lineHeight: 22 },
  finished: { color: c.muted },
  ends: { flexDirection: "row", alignItems: "center", gap: 10, paddingTop: 6 },
}));
