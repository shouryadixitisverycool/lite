// The touch side of loading a weight. Every drag has a tap that does the same,
// and the weight can still be typed on the deck's number pad.
import type { WeightUnit } from "@lite/core";
import { type RefObject, useEffect, useRef } from "react";
import { View } from "react-native";
import { Haptic } from "@/ui/haptic";
import { Icon } from "@/ui/icon";
import { Pressable } from "@/ui/pressable";
import { Text, themedStyles } from "@/ui/theme";
import { type Rig, STACK } from "./load";
import { toScreen } from "./math";
import { PLATES, plateSpec } from "./plates";
import {
  along,
  type Layout,
  type Loaded,
  type LoaderBox,
  SHELF_Y,
  SLOT,
  stackView,
  TRAY,
  trayAt,
} from "./scene";
import { EYE, stage } from "./stage";
import { usePan } from "./use-pan";

const PX_PER_PICK = 34;

export function Controls({
  rig,
  box,
  loaded,
  unit,
  total,
  sizes,
  layout: l,
  newKey,
  setFlying,
  put,
  take,
  set,
  cycleBar,
  origin,
  exact,
}: {
  rig: Rig;
  box: LoaderBox;
  loaded: Loaded;
  unit: WeightUnit;
  total: number;
  /** The shelf, light to heavy. */
  sizes: readonly number[];
  layout: Layout;
  newKey: () => string;
  setFlying: (f: { key: string; value: number } | null) => void;
  put: (value: number, key?: string) => void;
  take: (index: number) => void;
  /** True when the new load is last time's weight. */
  set: (value: number) => boolean;
  cycleBar: () => void;
  origin: RefObject<{ x: number; y: number }>;
  exact: string;
}) {
  const styles = useStyles();
  // Taken off screen mid-drag: a plate still in hand goes back to the tray.
  const letGo = useRef(setFlying);
  letGo.current = setFlying;
  useEffect(() => () => letGo.current(null), []);
  const plates = PLATES[unit];
  const step = (box.width - 32) / plates.length;
  const { slab, addOn, max } = STACK[unit];

  // From here on, everything steps through one function, so drags, taps and a screen reader agree.
  // A fast swipe steps again before the last step is drawn, so it counts from `live`.
  const live = useRef(total);
  live.current = total;
  const nudge = (by: number) => {
    const total = live.current;
    let next = total;
    if (rig.kind === "pick") {
      const i = sizes.indexOf(total);
      next = sizes[Math.min(sizes.length - 1, Math.max(0, i + by))] ?? total;
    } else if (rig.kind === "stack")
      next = Math.min(
        max,
        Math.max(
          0,
          // One step down from 57.5 takes the add-on off.
          ((by > 0
            ? Math.floor(total / slab + 1e-6)
            : Math.ceil(total / slab - 1e-6)) +
            by) *
            slab,
        ),
      );
    else {
      const small = (plates.at(-1)?.value ?? 1) * (rig.kind === "bar" ? 2 : 1);
      next = Math.max(0, total + by * small);
    }
    // A typed weight can be past the end of a machine's stack.
    if (by > 0 ? next <= total : next >= total) return Haptic.reject();
    live.current = next;
    if (set(next)) return Haptic.confirm();
    if (rig.kind === "stack") Haptic.click();
    else Haptic.tick();
  };
  const latest = useRef({ nudge });
  latest.current = { nudge };

  /** The plate under a finger, outermost first. */
  const plateAt = (x: number, y: number): number => {
    if (rig.kind !== "bar" && rig.kind !== "belt") return -1;
    for (let i = loaded.load.plates.length - 1; i >= 0; i--) {
      const spec = plateSpec(loaded.load.plates[i] as number, unit);
      const at =
        rig.kind === "bar"
          ? along(l, (l.seats[i] as number) + spec.t)
          : ([l.cx, l.cy + l.size * 0.53, 20] as const);
      const { x: px, y: py } = toScreen(at, box.width, box.height, EYE);
      const k = EYE / (EYE - at[2]);
      const r = spec.r * l.size * k * (rig.kind === "bar" ? 1 : 0.7);
      const rx = r * (rig.kind === "bar" ? Math.abs(Math.sin(l.rot[1])) : 0.95);
      if (((x - px) / rx) ** 2 + ((y - py) / r) ** 2 < 1) return i;
    }
    return -1;
  };

  // The big area: pull a plate off, walk the rack, move the pin.
  const drag = useRef({ plate: -1, stepped: 0 });
  const area = usePan({
    origin,
    axis: rig.kind === "pick" ? "x" : rig.kind === "stack" ? "y" : "any",
    claim: (x, y) =>
      rig.kind === "pick" || rig.kind === "stack" || plateAt(x, y) >= 0,
    onTap: (x, y) => {
      if (rig.kind === "bar" || rig.kind === "belt") return take(plateAt(x, y));
      if (rig.kind === "pick") {
        // On the shelf you take the one you touch. Below it, either side is one step.
        const slot = Math.round((x - l.cx) / SLOT);
        if (y < SHELF_Y + 10) {
          if (slot !== 0) latest.current.nudge(slot);
        } else if (Math.abs(x - l.cx) > box.width * 0.2)
          latest.current.nudge(x > l.cx ? 1 : -1);
        return;
      }
      const v = stackView(l, unit, total);
      let best = v.count;
      let gap = Number.POSITIVE_INFINITY;
      for (let n = v.first; n < v.first + v.rows; n++) {
        const d = Math.abs(v.y(n) - y);
        if (d < gap) {
          gap = d;
          best = n;
        }
      }
      const by = best - v.count;
      // Down counts the add-on as a step.
      if (by !== 0) latest.current.nudge(by < 0 && v.extra > 0 ? by - 1 : by);
    },
    onStart: ({ x0, y0 }) => {
      drag.current = { plate: plateAt(x0, y0), stepped: 0 };
    },
    onMove: ({ dx, dy }) => {
      const d = drag.current;
      if (rig.kind === "bar" || rig.kind === "belt") {
        const key = loaded.keys[d.plate];
        if (!key) return;
        const seat = along(l, l.seats[d.plate] ?? 0);
        stage.hold(key, {
          pos: [seat[0] + dx, seat[1] + dy, seat[2] + 60],
        });
        return;
      }
      const at =
        rig.kind === "pick"
          ? Math.trunc(-dx / PX_PER_PICK)
          : Math.trunc(dy / (l.size * 0.31));
      if (at === d.stepped) return;
      const by = at - d.stepped;
      d.stepped = at;
      latest.current.nudge(by);
    },
    onEnd: ({ dx, dy, vx }, cancelled) => {
      const d = drag.current;
      if (rig.kind === "bar" || rig.kind === "belt") {
        const key = loaded.keys[d.plate];
        if (!key) return;
        if (!cancelled && Math.hypot(dx, dy) > 64) take(d.plate);
        else stage.release(key);
        return;
      }
      // A flick keeps walking down the rack.
      const extra = rig.kind === "pick" ? Math.trunc(-vx * 5) : 0;
      if (!cancelled && extra !== 0) latest.current.nudge(extra);
    },
  });

  // The tray: pick a plate up and carry it to the bar.
  const carried = useRef<{ key: string; value: number } | null>(null);
  const tray = usePan({
    origin,
    axis: "any",
    onStart: ({ x0 }) => {
      const value = plates[Math.floor((x0 - 16) / step)]?.value;
      if (value === undefined) return;
      const f = { key: newKey(), value };
      carried.current = f;
      Haptic.tap();
      setFlying(f);
    },
    onMove: ({ x, y }) => {
      if (carried.current)
        stage.hold(carried.current.key, { pos: [x, y - 46, 160] });
    },
    onEnd: ({ y }, cancelled) => {
      const f = carried.current;
      carried.current = null;
      setFlying(null);
      if (!f || cancelled || y > trayAt(box) - 40) return;
      put(f.value, f.key);
      // After the plate has its seat, let it go there.
      setTimeout(() => stage.release(f.key), 0);
    },
  });

  return (
    <>
      <View
        {...area}
        style={[styles.area, { height: box.height - TRAY }]}
        accessible
        accessibilityRole="adjustable"
        accessibilityLabel="Weight"
        accessibilityValue={{ text: `${exact} ${unit}` }}
        accessibilityActions={[{ name: "increment" }, { name: "decrement" }]}
        onAccessibilityAction={(e) => {
          const a = e.nativeEvent.actionName;
          if (a === "increment") nudge(1);
          else if (a === "decrement") nudge(-1);
        }}
      />
      {rig.kind === "bar" && rig.bars.length > 1 && (
        <Pressable
          onPress={cycleBar}
          accessibilityRole="button"
          accessibilityLabel={`${loaded.load.bar} ${unit} bar`}
          accessibilityHint="Swaps the bar"
          style={styles.barTag}
        >
          <Text role="small" style={styles.barText}>
            {loaded.load.bar} {unit} bar
          </Text>
        </Pressable>
      )}
      {(rig.kind === "bar" || rig.kind === "belt") && (
        <View {...tray} style={styles.tray}>
          {plates.map((spec) => (
            <Pressable
              key={spec.value}
              onPress={() => put(spec.value)}
              accessibilityRole="button"
              accessibilityLabel={`Add ${spec.value} ${unit}${rig.kind === "bar" ? " each side" : ""}`}
              style={styles.flex}
            />
          ))}
        </View>
      )}
      {(rig.kind === "pick" || rig.kind === "stack") && (
        <View style={styles.steps}>
          <Step icon="remove" label="Lighter" onPress={() => nudge(-1)} />
          {rig.kind === "stack" && (
            <Step
              text={`+${addOn}`}
              label={`Add-on ${addOn} ${unit}`}
              onPress={() => {
                const base = Math.floor(total / slab + 1e-6) * slab;
                set(total === base ? base + addOn : base);
                Haptic.tick();
              }}
            />
          )}
          <Step icon="add" label="Heavier" onPress={() => nudge(1)} />
        </View>
      )}
    </>
  );
}

function Step({
  icon,
  text,
  label,
  onPress,
}: {
  icon?: "add" | "remove";
  text?: string;
  label: string;
  onPress: () => void;
}) {
  const styles = useStyles();
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={label}
      style={styles.step}
    >
      {icon && <Icon name={icon} size="medium" color="text" />}
      {text && <Text role="heading">{text}</Text>}
    </Pressable>
  );
}

const useStyles = themedStyles((c) => ({
  flex: { flex: 1 },
  area: { position: "absolute", left: 0, right: 0, top: 0 },
  barTag: {
    position: "absolute",
    right: 8,
    bottom: TRAY - 14,
    minHeight: 48,
    paddingHorizontal: 12,
    justifyContent: "center",
  },
  barText: { color: c.muted },
  tray: {
    position: "absolute",
    left: 16,
    right: 16,
    bottom: 0,
    height: TRAY,
    flexDirection: "row",
  },
  steps: {
    position: "absolute",
    left: 16,
    right: 16,
    bottom: 6,
    flexDirection: "row",
    gap: 8,
  },
  step: {
    flex: 1,
    height: 52,
    borderRadius: 8,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: c.secondary,
  },
}));
