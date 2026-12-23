import { DEFAULT_REST_SECONDS, formatWeight } from "@lite/core";
import { useCallback, useMemo, useRef, useState } from "react";
import { Pressable, ScrollView, View } from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import Animated, {
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
} from "react-native-reanimated";
import { useAppStore } from "@/data/app-store";
import { countLabel } from "@/friends/stats";
import { compactVolume, restLabel, SET_TYPE_LABELS } from "@/history/logic";
import { ceilingFor } from "@/scene/block-size";
import { Glyph } from "@/space/glyph";
import { Hold } from "@/space/hold";
import { Key } from "@/space/key";
import { SPRING } from "@/space/reduce-motion";
import { blockText, SetBlock } from "@/space/set-block";
import { Haptic } from "@/ui/haptic";
import { Text, themedStyles, useColors } from "@/ui/theme";
import { NotesInput, TitleInput, WorkoutClock } from "./components";
import type { LiveEntry, LiveSet, Session } from "./session";

const typeName = (t: string) =>
  SET_TYPE_LABELS[t as keyof typeof SET_TYPE_LABELS] ?? "Set";

/** A set in words: "Set 2, 80 kg × 8, done". */
function setLabel(s: LiveSet, unit: "kg" | "lb") {
  const w = s.plan.weightG;
  const r = s.plan.reps;
  return [
    s.type === "normal" ? `Set ${s.label}` : typeName(s.type),
    [w != null ? formatWeight(w, unit) : null, r != null ? `× ${r}` : null]
      .filter(Boolean)
      .join(" "),
    s.done ? "done" : "to do",
    s.done && s.prKinds.length > 0 ? "record" : null,
  ]
    .filter(Boolean)
    .join(", ");
}

/** The whole open workout: a row of blocks per exercise. Tap a block to pick it up. */
export function SessionView({
  session,
  top,
  bottom,
  noteFor,
  onSet,
  onLift,
  onEntryMenu,
  onAdd,
  rowRef,
}: {
  session: Session;
  top: number;
  bottom: number;
  /** Bumped to open an exercise's note, or the workout's with a null id. */
  noteFor: { entryId: string | null; n: number };
  onSet: (setId: string) => void;
  onLift: (entry: LiveEntry) => void;
  onEntryMenu: (entry: LiveEntry) => void;
  onAdd: () => void;
  /** The row of the set in hand, for the zoom to aim at. */
  rowRef: (y: number, h: number) => void;
}) {
  const styles = useStyles();
  const app = useAppStore();
  const { view, entries, current } = session;
  const scrollY = useRef(0);
  const rows = useRef(new Map<string, { y: number; h: number }>());
  const report = () => {
    const r = current ? rows.current.get(current.entry.id) : undefined;
    if (r) rowRef(r.y - scrollY.current, r.h);
  };
  return (
    <ScrollView
      contentContainerStyle={{
        paddingTop: top,
        paddingBottom: bottom,
        paddingHorizontal: 16,
      }}
      keyboardShouldPersistTaps="handled"
      scrollEventThrottle={64}
      onScroll={(e) => {
        scrollY.current = e.nativeEvent.contentOffset.y;
        report();
      }}
    >
      <TitleInput
        value={view.title}
        drafts={session.drafts}
        onCommit={session.saveTitle}
      />
      <View style={styles.meta}>
        <WorkoutClock startedAt={view.startedAt} />
        <Text style={styles.metaText}>
          {session.done}/{session.total}
        </Text>
        {session.volumeG > 0 && (
          <Text style={styles.metaText}>
            {compactVolume(session.volumeG, app.weightUnit)}
          </Text>
        )}
      </View>
      {(view.notes !== null || (noteFor.n > 0 && noteFor.entryId === null)) && (
        <NotesInput
          value={view.notes ?? ""}
          placeholder="Notes"
          label="Workout notes"
          focusRequest={noteFor.entryId === null ? noteFor.n : 0}
          drafts={session.drafts}
          onCommit={session.saveNotes}
        />
      )}
      {entries.map((entry) => (
        <Row
          key={entry.id}
          entry={entry}
          session={session}
          noteFocus={noteFor.entryId === entry.id ? noteFor.n : 0}
          onSet={onSet}
          onLift={() => onLift(entry)}
          onMenu={() => onEntryMenu(entry)}
          onPlace={(y, h) => {
            rows.current.set(entry.id, { y, h });
            report();
          }}
        />
      ))}
      <View style={styles.add}>
        <Key
          glyph="plus"
          label={entries.length === 0 ? "Exercise" : undefined}
          onPress={onAdd}
          tone={entries.length === 0 ? "ink" : "plain"}
          wide
          size={entries.length === 0 ? 96 : 60}
          a11y="Add exercise"
        />
      </View>
      {session.total > 0 && (
        <View style={styles.end}>
          <Key
            wide
            glyph="check"
            label="Finish"
            tone={session.done === session.total ? "ink" : "plain"}
            size={60}
            onPress={session.finish}
            a11y="Finish workout"
          />
        </View>
      )}
      <Hold
        glyph="trash"
        label="Discard"
        a11y="Discard workout"
        onDone={session.discard}
        ask={{
          title: "Discard workout?",
          message:
            session.done > 0
              ? `Deletes ${countLabel(session.done, "logged set")}. No undo.`
              : "",
          confirm: "Discard",
        }}
      />
    </ScrollView>
  );
}

function Row({
  entry,
  session,
  noteFocus,
  onSet,
  onLift,
  onMenu,
  onPlace,
}: {
  entry: LiveEntry;
  session: Session;
  noteFocus: number;
  onSet: (setId: string) => void;
  onLift: () => void;
  onMenu: () => void;
  onPlace: (y: number, h: number) => void;
}) {
  const styles = useStyles();
  const c = useColors();
  const app = useAppStore();
  const unit = app.weightUnit;
  const heightRef = useRef(160);
  const offset = useSharedValue(0);
  const held = useSharedValue(0);
  const base = useRef(0);
  const [lifted, setLifted] = useState(false);
  const ceiling = ceilingFor(...entry.sets.map((s) => s.plan.weightG));

  // Hold the name to pick the exercise up, then carry it past its neighbours.
  const js = useRef({ lift() {}, carry(_d: number) {}, drop(_ok: boolean) {} });
  js.current = {
    lift() {
      base.current = 0;
      setLifted(true);
      Haptic.lift();
    },
    carry(d) {
      const step = heightRef.current * 0.75;
      const past = Math.trunc((d - base.current) / step);
      if (past === 0) return;
      const by = past > 0 ? 1 : -1;
      base.current += by * heightRef.current;
      session.move(entry.id, by);
    },
    drop(ok) {
      if (ok) Haptic.land();
      setLifted(false);
    },
  };
  const lift = useCallback(() => js.current.lift(), []);
  const carry = useCallback((d: number) => js.current.carry(d), []);
  const drop = useCallback((ok: boolean) => js.current.drop(ok), []);
  const drag = useMemo(
    () =>
      Gesture.Pan()
        .activateAfterLongPress(280)
        .onStart(() => {
          held.value = withSpring(1, SPRING);
          runOnJS(lift)();
        })
        .onUpdate((e) => {
          offset.value = Math.max(-40, Math.min(40, e.translationY * 0.3));
          runOnJS(carry)(e.translationY);
        })
        // Also when something takes the finger away: the row is where you
        // carried it to, so it has to stop looking picked up.
        .onFinalize((_e, ok) => {
          held.value = withSpring(0, SPRING);
          offset.value = withSpring(0, SPRING);
          runOnJS(drop)(ok);
        }),
    [held, offset, lift, carry, drop],
  );
  const style = useAnimatedStyle(() => ({
    transform: [{ translateY: offset.value }, { scale: 1 + held.value * 0.03 }],
    zIndex: held.value > 0 ? 2 : 0,
  }));

  return (
    <Animated.View
      onLayout={(e) => {
        heightRef.current = e.nativeEvent.layout.height;
        onPlace(e.nativeEvent.layout.y, e.nativeEvent.layout.height);
      }}
      style={[styles.row, lifted && { backgroundColor: c.surface }, style]}
    >
      <View style={styles.head}>
        <GestureDetector gesture={drag}>
          <Pressable
            onPress={onLift}
            style={styles.name}
            accessibilityRole="button"
            accessibilityLabel={entry.name}
            accessibilityHint="Shows this lift over time"
            accessibilityActions={[
              { name: "up", label: "Move up" },
              { name: "down", label: "Move down" },
            ]}
            onAccessibilityAction={(e) =>
              session.move(entry.id, e.nativeEvent.actionName === "up" ? -1 : 1)
            }
          >
            <Text style={styles.nameText} numberOfLines={2}>
              {entry.name}
            </Text>
          </Pressable>
        </GestureDetector>
        {entry.restSeconds !== null && (
          <View style={styles.rest}>
            <Glyph name="clock" size={15} color={c.muted} />
            <Text style={styles.restText}>
              {restLabel(entry.restSeconds, DEFAULT_REST_SECONDS)}
            </Text>
          </View>
        )}
        <Pressable
          onPress={onMenu}
          hitSlop={8}
          style={styles.more}
          accessibilityRole="button"
          accessibilityLabel={`${entry.name} options`}
        >
          <Glyph name="more" size={22} color={c.muted} />
        </Pressable>
      </View>
      {(entry.notes !== null || noteFocus > 0) && (
        <NotesInput
          value={entry.notes ?? ""}
          placeholder="Note"
          label={`${entry.name} note`}
          focusRequest={noteFocus}
          drafts={session.drafts}
          onCommit={(t) => session.saveEntryNotes(entry.id, t)}
        />
      )}
      <View style={styles.blocks}>
        {entry.sets.map((s) => (
          <SetBlock
            key={s.id}
            set={{
              weightG: s.plan.weightG,
              reps: s.plan.reps,
            }}
            text={blockText(
              {
                weightG: s.plan.weightG,
                reps: s.plan.reps,
              },
              unit,
            )}
            group={entry.group}
            ceiling={ceiling}
            done={s.done}
            pr={s.done && s.prKinds.length > 0}
            here={s.id === session.current?.set.id}
            tag={s.type === "normal" ? undefined : s.label}
            label={setLabel(s, unit)}
            onPress={() => onSet(s.id)}
          />
        ))}
        <Pressable
          onPress={() => session.addSet(entry.id)}
          style={({ pressed }) => [styles.addSet, pressed && { opacity: 0.5 }]}
          accessibilityRole="button"
          accessibilityLabel={`Add set to ${entry.name}`}
        >
          <Glyph name="plus" size={20} color={c.muted} />
        </Pressable>
      </View>
      <View style={styles.ground} />
    </Animated.View>
  );
}

const useStyles = themedStyles((c) => ({
  meta: {
    flexDirection: "row",
    gap: 18,
    alignItems: "baseline",
    paddingBottom: 10,
  },
  metaText: {
    fontSize: 22,
    fontWeight: "600",
    color: c.muted,
    fontVariant: ["tabular-nums"],
  },
  row: { paddingTop: 14, marginHorizontal: -8, paddingHorizontal: 8 },
  head: { flexDirection: "row", alignItems: "center", gap: 10 },
  name: { flex: 1, minHeight: 44, justifyContent: "center" },
  nameText: { fontSize: 25, lineHeight: 27, fontWeight: "800" },
  rest: { flexDirection: "row", alignItems: "center", gap: 4 },
  restText: { fontSize: 17, color: c.muted, fontWeight: "600" },
  more: {
    width: 44,
    height: 44,
    alignItems: "center",
    justifyContent: "center",
  },
  blocks: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "flex-end",
    gap: 6,
    rowGap: 12,
    paddingTop: 4,
  },
  addSet: {
    width: 44,
    height: 44,
    marginBottom: 24,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 2,
    borderStyle: "dashed",
    borderColor: c.muted,
  },
  // The ground the row stands on, under the blocks and above their reps.
  ground: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 22,
    height: 2,
    backgroundColor: c.secondary,
    zIndex: -1,
  },
  add: { marginTop: 18, marginBottom: 14, flexDirection: "row" },
  end: { flexDirection: "row", marginBottom: 14 },
}));
