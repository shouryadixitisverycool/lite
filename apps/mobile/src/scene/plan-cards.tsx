import type { RoutineFolderView, Uuid } from "@lite/core";
import { useRouter } from "expo-router";
import {
  type ComponentRef,
  useCallback,
  useMemo,
  useRef,
  useState,
} from "react";
import { Pressable, View } from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import Animated, {
  runOnJS,
  type SharedValue,
  useAnimatedReaction,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
} from "react-native-reanimated";
import { useRoutineActions } from "@/routines/actions";
import { plural } from "@/routines/logic";
import { confirmAction } from "@/settings/confirm";
import { Glyph } from "@/space/glyph";
import { Hold } from "@/space/hold";
import { Key } from "@/space/key";
import { type Choice, Menu } from "@/space/menu";
import { NameSheet } from "@/space/name-sheet";
import { growFrom } from "@/space/origin";
import { SPRING } from "@/space/reduce-motion";
import { Haptic } from "@/ui/haptic";
import { Text, themedStyles, useColors } from "@/ui/theme";
import { useActive } from "@/workout/session";
import type { Plan, Plans } from "./timeline-data";
import {
  anchorX,
  PLAN_STRIDE,
  pixelsPerDay,
  planDay,
  WEEK_PPD,
} from "./view-model";

const CARD = PLAN_STRIDE * WEEK_PPD;

type Sheet =
  | { kind: "plan"; plan: Plan }
  | { kind: "move"; plan: Plan }
  | { kind: "folder"; folder: RoutineFolderView }
  | { kind: "name"; folder: RoutineFolderView | null }
  | null;

/**
 * Routines, standing past today. Tap one to open it, play to start it, or
 * pick it up and carry it back to today.
 */
export function PlanCards({
  plans: { plans, folders },
  slab,
  today,
  cam,
  level,
  tilt,
  width,
  floorY,
  onChanged,
}: {
  plans: Plans;
  /** Height of one planned set. */
  slab: number;
  today: number;
  cam: SharedValue<number>;
  level: SharedValue<number>;
  tilt: SharedValue<number>;
  width: number;
  floorY: number;
  onChanged: () => Promise<void>;
}) {
  const styles = useStyles();
  const router = useRouter();
  const { refresh: refreshActive } = useActive();
  const changed = useCallback(
    () => Promise.all([onChanged(), refreshActive()]).then(() => {}),
    [onChanged, refreshActive],
  );
  const actions = useRoutineActions(changed);
  const [sheet, setSheet] = useState<Sheet>(null);
  const [nameError, setNameError] = useState<string | null>(null);

  const strip = useAnimatedStyle(() => {
    const ppd = pixelsPerDay(level.value, width);
    const o =
      (1 - Math.min(1, Math.max(0, level.value - 3) * 4)) *
      (1 - tilt.value * 2);
    return {
      opacity: Math.max(0, o),
      display: o <= 0.02 ? ("none" as const) : ("flex" as const),
      transform: [
        {
          translateX:
            anchorX(level.value, width) + (planDay(today, 0) - cam.value) * ppd,
        },
      ],
    };
  });
  // Off the front of the screen they take no touches meant for towers.
  const [near, setNear] = useState(false);
  useAnimatedReaction(
    () => cam.value > today - 2.6 && level.value < 3.2 && tilt.value < 0.3,
    (now, before) => {
      if (now !== before) runOnJS(setNear)(now);
    },
    [today],
  );

  const start = (plan: Plan) =>
    void actions.start(plan).then(() => refreshActive());

  const rows: Choice[][] = (() => {
    if (sheet?.kind === "plan") {
      const p = sheet.plan;
      return [
        [
          {
            glyph: "edit",
            label: "Edit",
            onPress: () =>
              router.push({ pathname: "/routines/edit", params: { id: p.id } }),
          },
          {
            glyph: "copy",
            label: "Duplicate",
            onPress: () => void actions.duplicate(p.id),
          },
          {
            glyph: "folder",
            label: "Move",
            onPress: () => setSheet({ kind: "move", plan: p }),
          },
        ],
      ];
    }
    if (sheet?.kind === "move") {
      const p = sheet.plan;
      return [
        [
          ...[null, ...folders].map((f) => ({
            key: f?.id ?? "none",
            glyph: f ? ("folder" as const) : ("minus" as const),
            label: f?.name ?? "No folder",
            selected: p.folderId === (f?.id ?? null),
            onPress: () => {
              if (p.folderId !== (f?.id ?? null))
                void actions.move(p.id, f?.id ?? null);
            },
          })),
          {
            glyph: "plus" as const,
            label: "New",
            a11y: "New folder",
            onPress: () => {
              setNameError(null);
              setSheet({ kind: "name", folder: null });
            },
          },
        ],
      ];
    }
    if (sheet?.kind === "folder") {
      const f = sheet.folder;
      return [
        [
          {
            glyph: "edit",
            label: "Rename",
            onPress: () => {
              setNameError(null);
              setSheet({ kind: "name", folder: f });
            },
          },
          {
            glyph: "plus",
            label: "Routine",
            a11y: `New routine in ${f.name}`,
            onPress: () =>
              router.push({
                pathname: "/routines/edit",
                params: { folderId: f.id },
              }),
          },
          {
            glyph: "trash",
            label: "Delete",
            danger: true,
            onPress: () =>
              void confirmAction({
                title: `Delete ${f.name}?`,
                message: f.routineCount > 0 ? "Its routines stay." : "",
                confirm: "Delete",
                destructive: true,
              }).then((ok) => ok && actions.deleteFolder(f.id)),
          },
        ],
      ];
    }
    return [];
  })();

  // A bracket on the ground under each folder's run of plans.
  const brackets = folders.map((f) => {
    const idx = plans.flatMap((p, i) => (p.folderId === f.id ? [i] : []));
    return { folder: f, from: idx[0], n: idx.length };
  });
  const loose = brackets.filter((b) => b.n === 0);

  return (
    <>
      <Animated.View
        style={[styles.strip, strip]}
        pointerEvents={near ? "box-none" : "none"}
      >
        {plans.map((p, i) => (
          <Card
            key={p.id}
            plan={p}
            index={i}
            slab={slab}
            floorY={floorY}
            reach={(planDay(today, i) - today) * WEEK_PPD}
            busy={actions.busy?.kind === "start" && actions.busy.id === p.id}
            onStart={() => start(p)}
            onMenu={() => setSheet({ kind: "plan", plan: p })}
          />
        ))}
        {brackets.map((b) =>
          b.from === undefined ? null : (
            <Pressable
              key={b.folder.id}
              onPress={() => setSheet({ kind: "folder", folder: b.folder })}
              accessibilityRole="button"
              accessibilityLabel={`Folder ${b.folder.name}`}
              hitSlop={8}
              style={[
                styles.bracket,
                {
                  left: b.from * CARD - CARD / 2 + 10,
                  width: b.n * CARD - 20,
                  top: floorY + 34,
                },
              ]}
            >
              <View style={styles.bracketLine} />
              <Text style={styles.folder} numberOfLines={1}>
                {b.folder.name}
              </Text>
            </Pressable>
          ),
        )}
        <NewPlan
          x={plans.length * CARD}
          floorY={floorY}
          onFolder={() => {
            setNameError(null);
            setSheet({ kind: "name", folder: null });
          }}
        />
        {loose.map((b, i) => (
          <Pressable
            key={b.folder.id}
            onPress={() => setSheet({ kind: "folder", folder: b.folder })}
            accessibilityRole="button"
            accessibilityLabel={`Folder ${b.folder.name}, empty`}
            style={[
              styles.loose,
              { left: plans.length * CARD + 64, top: floorY - 40 - i * 40 },
            ]}
          >
            <Glyph name="folder" size={18} />
            <Text style={styles.folder}>{b.folder.name}</Text>
          </Pressable>
        ))}
      </Animated.View>
      <Menu
        open={sheet !== null && sheet.kind !== "name"}
        title={
          sheet?.kind === "folder"
            ? sheet.folder.name
            : sheet?.kind === "plan" || sheet?.kind === "move"
              ? sheet.plan.name
              : ""
        }
        rows={rows}
        onClose={() => setSheet(null)}
      >
        {sheet?.kind === "plan" ? (
          <Hold
            glyph="trash"
            label="Delete"
            a11y={`Delete ${sheet.plan.name}`}
            onDone={() => {
              const id: Uuid = sheet.plan.id;
              setSheet(null);
              void actions.remove(id);
            }}
            ask={{
              title: `Delete ${sheet.plan.name}?`,
              message: "Past workouts stay.",
              confirm: "Delete",
            }}
          />
        ) : null}
      </Menu>
      <NameSheet
        open={sheet?.kind === "name"}
        title={
          sheet?.kind === "name" && sheet.folder
            ? "Rename folder"
            : "New folder"
        }
        initial={sheet?.kind === "name" ? (sheet.folder?.name ?? "") : ""}
        error={nameError}
        busy={actions.busy !== null}
        onClose={() => setSheet(null)}
        onSubmit={async (name) => {
          if (sheet?.kind !== "name") return;
          const r = sheet.folder
            ? await actions.renameFolder(sheet.folder.id, name)
            : await actions.createFolder(name);
          if (r.ok) setSheet(null);
          else setNameError(r.message);
        }}
      />
    </>
  );
}

function Card({
  plan,
  index,
  slab,
  floorY,
  reach,
  busy,
  onStart,
  onMenu,
}: {
  plan: Plan;
  index: number;
  slab: number;
  floorY: number;
  /** How far left today is, in pixels. */
  reach: number;
  busy: boolean;
  onStart: () => void;
  onMenu: () => void;
}) {
  const styles = useStyles();
  const c = useColors();
  const router = useRouter();
  const ref = useRef<ComponentRef<typeof View>>(null);
  const x = useSharedValue(0);
  const y = useSharedValue(0);
  const held = useSharedValue(0);
  const h = Math.max(48, plan.sets * slab);

  const js = useRef({
    lift() {},
    near() {},
    drop(_dx: number, _dy: number) {},
  });
  js.current = {
    lift: () => Haptic.lift(),
    near: () => Haptic.confirm(),
    drop(dx, dy) {
      // Carried back to today: do it now. Barely moved: they wanted the menu.
      if (dx < -Math.min(90, reach * 0.6)) {
        Haptic.land();
        onStart();
      } else if (Math.hypot(dx, dy) < 12) onMenu();
      else Haptic.wall();
    },
  };
  const lift = useCallback(() => js.current.lift(), []);
  const nearNow = useCallback(() => js.current.near(), []);
  const drop = useCallback((a: number, b: number) => js.current.drop(a, b), []);
  const line = -Math.min(90, reach * 0.6);
  useAnimatedReaction(
    () => x.value < line,
    (now, before) => {
      if (before === false && now) runOnJS(nearNow)();
    },
    [line],
  );
  const carry = useMemo(
    () =>
      Gesture.Pan()
        .activateAfterLongPress(240)
        .onStart(() => {
          held.value = withSpring(1, SPRING);
          runOnJS(lift)();
        })
        .onUpdate((e) => {
          x.value = e.translationX;
          y.value = e.translationY;
        })
        .onEnd((e, done) => {
          if (done) runOnJS(drop)(e.translationX, e.translationY);
        })
        .onFinalize(() => {
          held.value = withSpring(0, SPRING);
          x.value = withSpring(0, SPRING);
          y.value = withSpring(0, SPRING);
        }),
    [held, lift, drop, x, y],
  );
  const style = useAnimatedStyle(() => ({
    transform: [
      { translateX: x.value },
      { translateY: y.value - held.value * 14 },
      { scale: 1 + held.value * 0.06 },
    ],
    zIndex: held.value > 0 ? 3 : 0,
  }));
  const solid = useAnimatedStyle(() => ({ opacity: held.value * 0.9 }));

  return (
    <Animated.View
      style={[
        styles.card,
        {
          left: index * CARD - CARD / 2,
          width: CARD,
          top: floorY - h - 88,
          height: h + 88,
        },
        style,
      ]}
      pointerEvents="box-none"
    >
      <GestureDetector gesture={carry}>
        <Pressable
          ref={ref}
          onPress={() =>
            growFrom(ref, () => {
              Haptic.zoomIn();
              router.push({
                pathname: "/routines/edit",
                params: { id: plan.id },
              });
            })
          }
          accessibilityRole="button"
          accessibilityLabel={`${plan.name}, ${plural(plan.sets, "set")}`}
          accessibilityHint="Opens the routine"
          accessibilityActions={[
            { name: "start", label: "Start" },
            { name: "more", label: "Options" },
          ]}
          onAccessibilityAction={(e) =>
            e.nativeEvent.actionName === "start" ? onStart() : onMenu()
          }
          style={styles.body}
        >
          <Animated.View
            style={[
              styles.held,
              { height: h, backgroundColor: c.surface },
              solid,
            ]}
          />
          <Text style={styles.name} numberOfLines={2}>
            {plan.name}
          </Text>
          <View style={{ height: h }} />
        </Pressable>
      </GestureDetector>
      <View style={[styles.play, { top: 88 + h / 2 - 28 }]}>
        <Key
          glyph="play"
          tone="ink"
          size={48}
          busy={busy}
          onPress={onStart}
          a11y={`Start ${plan.name}`}
        />
      </View>
    </Animated.View>
  );
}

function NewPlan({
  x,
  floorY,
  onFolder,
}: {
  x: number;
  floorY: number;
  onFolder: () => void;
}) {
  const styles = useStyles();
  const c = useColors();
  const router = useRouter();
  const ref = useRef<ComponentRef<typeof View>>(null);
  return (
    <View
      style={[styles.fresh, { left: x - CARD / 2 + 14, top: floorY - 120 }]}
    >
      <Pressable
        ref={ref}
        onPress={() =>
          growFrom(ref, () => {
            Haptic.zoomIn();
            router.push("/routines/edit");
          })
        }
        onLongPress={onFolder}
        accessibilityRole="button"
        accessibilityLabel="New routine"
        accessibilityActions={[{ name: "folder", label: "New folder" }]}
        onAccessibilityAction={onFolder}
        style={styles.freshBox}
      >
        <Glyph name="plus" size={32} color={c.muted} />
      </Pressable>
    </View>
  );
}

const useStyles = themedStyles((c) => ({
  strip: { position: "absolute", left: 0, top: 0, width: 1, height: "100%" },
  card: { position: "absolute" },
  body: { flex: 1, justifyContent: "flex-end", paddingHorizontal: CARD * 0.17 },
  held: {
    position: "absolute",
    left: CARD * 0.17,
    right: CARD * 0.17,
    bottom: 0,
  },
  name: {
    fontSize: 22,
    lineHeight: 23,
    fontWeight: "800",
    marginBottom: 8,
    textAlign: "center",
  },
  play: { position: "absolute", alignSelf: "center" },
  bracket: { position: "absolute", minHeight: 30 },
  bracketLine: { height: 3, backgroundColor: c.muted },
  folder: { fontSize: 17, fontWeight: "600", color: c.muted, marginTop: 2 },
  loose: {
    position: "absolute",
    flexDirection: "row",
    gap: 6,
    alignItems: "center",
    width: 130,
    height: 36,
  },
  fresh: { position: "absolute", width: CARD - 28, height: 120 },
  freshBox: {
    flex: 1,
    borderWidth: 2.5,
    borderStyle: "dashed",
    borderColor: c.muted,
    alignItems: "center",
    justifyContent: "center",
  },
}));
