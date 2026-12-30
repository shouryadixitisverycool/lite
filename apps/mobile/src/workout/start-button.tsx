import type { RoutineSummary } from "@lite/core";
import { useRouter } from "expo-router";
import { type ReactNode, useMemo, useState } from "react";
import { View } from "react-native";
import { whenLabel } from "@/friends/logic";
import { useRoutineActions } from "@/routines/actions";
import { useNowToday } from "@/routines/use-today";
import { BottomSheet, SheetScroll } from "@/ui/bottom-sheet";
import { Haptic } from "@/ui/haptic";
import type { IconName } from "@/ui/icon";
import { useLargeText } from "@/ui/large-text";
import { Pressable, type PressHaptic } from "@/ui/pressable";
import { Text, themedStyles } from "@/ui/theme";
import { useActiveWorkout, useOpenWorkout } from "./active-workout";
import { planStart, type StartPlan } from "./start-plan";
import { useStartWorkout } from "./use-start-workout";

const CHOOSE = "Choose a workout";

const nothing = () => {};

interface StartButton {
  /** Null until it's known what a tap does. The button is off until then. */
  icon: IconName | null;
  /** What a tap does, in words. */
  label: string;
  /** The same for a screen reader, which can't see the icon. */
  spoken: string;
  haptic: PressHaptic;
  busy: boolean;
  onPress: () => void;
  /** Opens the drawer. Undefined while a workout runs, so a hold is a tap then. */
  onLongPress: (() => void) | undefined;
  /** For a screen reader's action. Undefined when a tap opens the drawer too. */
  longPressLabel: string | undefined;
  /** Pass both on. What the button does can't change under a finger. */
  onPressIn: () => void;
  onPressOut: () => void;
  /** The drawer. Render it anywhere beside the button. */
  sheet: ReactNode;
}

/**
 * The button that goes back to the running workout, starts the routine planned
 * for today, or opens a drawer to pick one (docs/UI.md, "The start button").
 * The One UI bar and Home's pinned button both use it.
 */
export function useStartButton(): StartButton {
  const router = useRouter();
  const { workout, routines, refresh } = useActiveWorkout();
  const openWorkout = useOpenWorkout();
  const startEmpty = useStartWorkout();
  const nowMs = useNowToday();
  const actions = useRoutineActions(nothing, async () => {
    // As with an empty workout, the bar has changed before the workout covers it.
    await refresh();
    router.push("/workout");
  });
  const plan = useMemo(
    () => routines && planStart(routines, nowMs),
    [routines, nowMs],
  );
  // What it was when the finger landed. A sync or midnight can change it before the finger lifts.
  const [held, setHeld] = useState<{
    workout: typeof workout;
    plan: typeof plan;
  } | null>(null);
  const now = held ?? { workout, plan };
  // The drawer keeps the list it opened with, also while it slides away.
  const [drawer, setDrawer] = useState<{
    open: boolean;
    plan: StartPlan | null;
  }>({ open: false, plan: null });
  // Opened after a failed read, it takes the first list that comes and keeps that.
  if (drawer.open && !drawer.plan && plan) setDrawer({ open: true, plan });
  const close = () => setDrawer((d) => ({ ...d, open: false }));
  const choose = () => {
    // The last read failed, so the next tap may find them.
    if (!now.plan) void refresh();
    setDrawer({ open: true, plan: now.plan });
  };

  const today = now.plan?.today ?? [];
  const only = today.length === 1 ? today[0] : undefined;
  const shared = {
    busy: actions.busy?.kind === "start",
    onPressIn: () => setHeld(now),
    onPressOut: () => setHeld(null),
    sheet: (
      <StartSheet
        visible={drawer.open}
        plan={drawer.plan}
        onClose={close}
        onRoutine={(r) => {
          close();
          void actions.start(r);
        }}
        onEmpty={() => {
          close();
          void startEmpty();
        }}
        onNewRoutine={() => {
          close();
          router.push("/routines/edit");
        }}
      />
    ),
  };
  if (now.workout)
    return {
      ...shared,
      icon: "keyboard_return",
      label: "Back to workout",
      spoken: "Back to workout",
      haptic: "none",
      onPress: openWorkout,
      onLongPress: undefined,
      longPressLabel: undefined,
    };
  const hold = () => {
    Haptic.tap();
    choose();
  };
  if (only)
    return {
      ...shared,
      icon: "play_arrow",
      label: `Start ${only.name}`,
      spoken: `Start ${only.name}`,
      // A started routine plays its own.
      haptic: "none",
      onPress: () => void actions.start(only),
      onLongPress: hold,
      longPressLabel: CHOOSE,
    };
  return {
    ...shared,
    icon:
      now.workout === undefined
        ? null
        : today.length > 0
          ? "play_arrow"
          : "add",
    label: CHOOSE,
    spoken:
      today.length > 0 ? `${CHOOSE}, ${today.length} planned today` : CHOOSE,
    haptic: "tap",
    onPress: choose,
    onLongPress: hold,
    longPressLabel: undefined,
  };
}

/** Today's routines, then the others with the one to do next on top, then an empty workout. A tap starts it. */
function StartSheet({
  visible,
  plan,
  onClose,
  onRoutine,
  onEmpty,
  onNewRoutine,
}: {
  visible: boolean;
  /** Null when the routines couldn't be read. */
  plan: StartPlan | null;
  onClose: () => void;
  onRoutine: (routine: RoutineSummary) => void;
  onEmpty: () => void;
  onNewRoutine: () => void;
}) {
  const styles = useStyles();
  const last = (r: RoutineSummary) => {
    const at = plan?.finishedMs.get(r.id);
    const when = at === undefined ? null : whenLabel(at, Date.now());
    return when === "Today" ? "Done today" : when;
  };
  const none = plan && plan.today.length + plan.others.length === 0;
  return (
    <BottomSheet
      testID="start-sheet"
      visible={visible}
      style={styles.sheet}
      onClose={onClose}
    >
      <Text role="heading" style={styles.title} accessibilityRole="header">
        Start workout
      </Text>
      <SheetScroll style={styles.list} contentContainerStyle={styles.rows}>
        {!plan && (
          <Text role="small" style={styles.failed}>
            Couldn't load your routines
          </Text>
        )}
        {plan?.today.map((r) => (
          <Row
            key={r.id}
            label={r.name}
            note="Today"
            strong
            onPress={() => onRoutine(r)}
          />
        ))}
        {plan?.others.map((r) => {
          const next = r.id === plan.upNext;
          const when = last(r);
          return (
            <Row
              key={r.id}
              label={r.name}
              note={next ? ["Up next", when].filter(Boolean).join(", ") : when}
              strong={next}
              onPress={() => onRoutine(r)}
            />
          );
        })}
        {none && (
          <Row label="New routine" haptic="none" onPress={onNewRoutine} />
        )}
        <View style={styles.last}>
          <Row label="Empty workout" haptic="tap" onPress={onEmpty} />
        </View>
      </SheetScroll>
    </BottomSheet>
  );
}

function Row({
  label,
  note = null,
  strong = false,
  // A started routine plays its own.
  haptic = "none",
  onPress,
}: {
  label: string;
  note?: string | null;
  /** Planned today or up next. */
  strong?: boolean;
  haptic?: PressHaptic;
  onPress: () => void;
}) {
  const styles = useStyles();
  const large = useLargeText();
  return (
    <Pressable
      haptic={haptic}
      feedback="dim"
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={note ? `${label}, ${note}` : label}
      style={[styles.row, large && styles.rowLarge]}
    >
      <Text
        style={[styles.name, large && styles.nameLarge]}
        numberOfLines={large ? undefined : 2}
      >
        {label}
      </Text>
      {note && (
        <Text role="small" style={strong && styles.strong}>
          {note}
        </Text>
      )}
    </Pressable>
  );
}

const useStyles = themedStyles((c) => ({
  sheet: { maxHeight: "90%" },
  title: { paddingBottom: 8 },
  // Into the sheet's 16 of padding, so the scroll bar clears the notes.
  list: { flexGrow: 0, flexShrink: 1, marginRight: -16 },
  rows: { paddingRight: 16 },
  failed: { paddingVertical: 12 },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    minHeight: 56,
    paddingVertical: 8,
  },
  // With large text the note goes under the name.
  rowLarge: {
    flexDirection: "column",
    alignItems: "flex-start",
    justifyContent: "center",
    gap: 0,
  },
  name: { flex: 1, minWidth: 0, fontSize: 16, fontWeight: "600" },
  nameLarge: { flexGrow: 0, flexShrink: 1, flexBasis: "auto" },
  strong: { color: c.text, fontWeight: "600" },
  last: { marginTop: 4, borderTopWidth: 1, borderColor: c.line },
}));
