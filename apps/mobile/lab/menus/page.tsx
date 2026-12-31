// A stand-in for the workout page behind the menus, with made-up exercises. Its sets tick and its exercises open.
import { Stack, useRouter } from "expo-router";
import type { ReactNode, Ref } from "react";
import { ScrollView, View, type ViewInstance } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Button } from "@/ui/button";
import { Haptic } from "@/ui/haptic";
import { Icon } from "@/ui/icon";
import { useLargeText } from "@/ui/large-text";
import { Pressable } from "@/ui/pressable";
import { Text, themedStyles } from "@/ui/theme";
import { restText } from "./rest";
import { countSets, DEFAULT_REST, editLift, type Lift, workout } from "./store";

export function WorkoutPage({
  onMenu,
  onLiftMenu,
  menuRef,
  liftMenuRef,
  top,
  underName,
  end,
  children,
}: {
  onMenu: () => void;
  onLiftMenu: (lift: Lift) => void;
  menuRef?: Ref<ViewInstance>;
  liftMenuRef?: Ref<ViewInstance>;
  /** Above the exercises. */
  top?: ReactNode;
  /** Between the open exercise's name and its sets. */
  underName?: (lift: Lift) => ReactNode;
  /** After the last exercise. */
  end?: ReactNode;
  /** The menus. */
  children?: ReactNode;
}) {
  const styles = useStyles();
  const router = useRouter();
  const inset = useSafeAreaInsets();
  const large = useLargeText();
  const { lifts, title, open, isPrivate } = workout.use();
  const { done, total } = countSets(lifts);
  const status = (
    <Text role="small">
      24 min, {done} of {total} sets{isPrivate ? ", private" : ""}
    </Text>
  );
  // Where the app has them. They only buzz here.
  const buttons = (
    <View style={styles.buttons}>
      {total > 0 && (
        <Button
          label="Zen"
          kind="plain"
          accessibilityLabel="Zen mode"
          onPress={() => {}}
        />
      )}
      <Button label="Finish" haptic="none" onPress={() => Haptic.confirm()} />
    </View>
  );
  return (
    <View style={[styles.page, { paddingTop: inset.top }]}>
      <Stack.Screen options={{ headerShown: false }} />
      <View style={styles.header}>
        <Pressable
          onPress={() => router.navigate("/")}
          accessibilityRole="button"
          accessibilityLabel="Leave workout"
          style={styles.square}
        >
          <Icon name="keyboard_arrow_down" />
        </Pressable>
        <View style={styles.grow}>
          <Text role="title" numberOfLines={1}>
            {title}
          </Text>
          {!large && status}
        </View>
        {!large && buttons}
        <Dots label="Workout options" onPress={onMenu} at={menuRef} />
      </View>
      {large && (
        <View style={styles.under}>
          {status}
          {buttons}
        </View>
      )}
      <ScrollView
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ paddingBottom: 32 + inset.bottom }}
      >
        {top}
        {lifts.map((lift) =>
          lift.id === open ? (
            <View key={lift.id} style={styles.open}>
              <View style={styles.name}>
                <View style={styles.grow}>
                  <Text role="heading">{lift.name}</Text>
                  <Text role="small">
                    {lift.about}
                    {!underName &&
                      `, rest ${restText(lift.rest ?? DEFAULT_REST).toLowerCase()}`}
                  </Text>
                </View>
                <Dots
                  label={`${lift.name} options`}
                  onPress={() => onLiftMenu(lift)}
                  at={liftMenuRef}
                />
              </View>
              {underName ? underName(lift) : <LiftNotes lift={lift} />}
              <Sets lift={lift} />
            </View>
          ) : (
            <Closed key={lift.id} lift={lift} />
          ),
        )}
        {end}
      </ScrollView>
      {children}
    </View>
  );
}

function LiftNotes({ lift }: { lift: Lift }) {
  const styles = useStyles();
  if (!lift.always && !lift.today) return null;
  return (
    <View style={styles.liftNotes}>
      {lift.always !== "" && <Text>{lift.always}</Text>}
      {lift.today !== "" && <Text role="small">Today: {lift.today}</Text>}
    </View>
  );
}

function Dots({
  label,
  onPress,
  at,
}: {
  label: string;
  onPress: () => void;
  at: Ref<ViewInstance> | undefined;
}) {
  const styles = useStyles();
  return (
    <View ref={at} collapsable={false}>
      <Pressable
        haptic="tap"
        onPress={onPress}
        accessibilityRole="button"
        accessibilityLabel={label}
        style={styles.square}
      >
        <Icon name="more_horiz" color="muted" />
      </Pressable>
    </View>
  );
}

function Sets({ lift }: { lift: Lift }) {
  const styles = useStyles();
  return (
    <>
      {lift.sets.map((set, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: a set is its place.
        <View key={i} style={styles.set}>
          <Text style={styles.setNumber}>{i + 1}</Text>
          <Text role="value" style={[styles.grow, !set.done && styles.faint]}>
            {set.kg} kg × {set.reps}
          </Text>
          <Pressable
            onPress={() => {
              if (set.done) Haptic.tick();
              else Haptic.confirm();
              editLift(lift.id, {
                sets: lift.sets.map((s) =>
                  s === set ? { ...s, done: !s.done } : s,
                ),
              });
            }}
            accessibilityRole="checkbox"
            accessibilityLabel={`Set ${i + 1}`}
            accessibilityState={{ checked: set.done }}
            style={styles.square}
          >
            <View style={[styles.check, set.done && styles.done]}>
              <Icon name="check" color={set.done ? "onAccent" : "faint"} />
            </View>
          </Pressable>
        </View>
      ))}
    </>
  );
}

function Closed({ lift }: { lift: Lift }) {
  const styles = useStyles();
  return (
    <Pressable
      feedback="dim"
      haptic="tick"
      onPress={() => workout.set({ open: lift.id })}
      accessibilityRole="button"
      accessibilityLabel={lift.name}
      style={styles.closed}
    >
      <View style={styles.grow}>
        <Text style={styles.strong}>{lift.name}</Text>
        <Text role="small">{lift.sets[0]?.kg} kg</Text>
      </View>
      <View style={styles.cells}>
        {lift.sets.map((s, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: a set is its place.
          <View key={i} style={[styles.cell, s.done && styles.done]}>
            <Text
              style={[styles.strong, s.done ? styles.onDone : styles.faint]}
            >
              {s.reps}
            </Text>
          </View>
        ))}
      </View>
    </Pressable>
  );
}

const useStyles = themedStyles((c, dark) => ({
  page: { flex: 1, backgroundColor: c.background },
  grow: { flex: 1, minWidth: 0 },
  strong: { fontWeight: "600" },
  faint: { color: c.faint },
  header: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    padding: 4,
    paddingBottom: 12,
  },
  under: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    paddingHorizontal: 16,
    paddingBottom: 12,
  },
  buttons: { flexDirection: "row", alignItems: "center", gap: 4 },
  square: {
    width: 48,
    height: 48,
    alignItems: "center",
    justifyContent: "center",
  },
  open: {
    paddingVertical: 8,
    borderBottomWidth: 1,
    borderTopWidth: 1,
    borderColor: c.line,
  },
  name: {
    flexDirection: "row",
    alignItems: "center",
    paddingLeft: 16,
    paddingRight: 4,
  },
  liftNotes: { paddingHorizontal: 16, paddingBottom: 8, gap: 2 },
  set: {
    flexDirection: "row",
    alignItems: "center",
    paddingLeft: 16,
    paddingRight: 8,
    minHeight: 52,
  },
  setNumber: { minWidth: 32, color: c.muted, fontWeight: "600" },
  check: {
    width: 40,
    height: 40,
    borderRadius: 8,
    alignItems: "center",
    justifyContent: "center",
    ...(dark
      ? { backgroundColor: c.secondary }
      : { borderWidth: 1.5, borderColor: c.line }),
  },
  done: { backgroundColor: c.accent, borderColor: c.accent },
  onDone: { color: c.onAccent },
  closed: {
    minHeight: 64,
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingHorizontal: 16,
    paddingVertical: 12,
  },
  cells: { flexDirection: "row", flexWrap: "wrap", gap: 6, maxWidth: "50%" },
  cell: {
    minWidth: 36,
    minHeight: 36,
    paddingHorizontal: 6,
    borderRadius: 8,
    alignItems: "center",
    justifyContent: "center",
    ...(dark
      ? { backgroundColor: c.secondary }
      : { borderWidth: 1.5, borderColor: c.line }),
  },
}));
