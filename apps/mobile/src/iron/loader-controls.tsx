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
import { PLATES } from "./plates";
import {
  barNameSpan,
  carriedAt,
  farId,
  type Layout,
  type Loaded,
  type LoaderBox,
  plateUnder,
  SHELF_Y,
  SLOT,
  stackView,
  TRAY,
  trayAt,
} from "./scene";
import type { Slider } from "./slider";
import { stage } from "./stage";
import { usePan } from "./use-pan";

/** A finger that rested this long before it let go wasn't a flick. */
const RESTED_MS = 80;

export function Controls({
  rig,
  box,
  loaded,
  unit,
  total,
  shelf: { sizes, slider },
  layout: l,
  newKey,
  setFlying,
  put,
  take,
  set,
  rest,
  cycleBar,
  origin,
  exact,
}: {
  rig: Rig;
  box: LoaderBox;
  loaded: Loaded;
  unit: WeightUnit;
  total: number;
  shelf: { sizes: readonly number[]; slider: Slider };
  layout: Layout;
  newKey: () => string;
  setFlying: (f: { key: string; value: number } | null) => void;
  put: (value: number, key?: string) => void;
  take: (index: number) => void;
  /** True when the new load is last time's weight. */
  set: (value: number, sliding?: boolean) => boolean;
  rest: () => number;
  cycleBar: () => void;
  origin: RefObject<{ x: number; y: number }>;
  exact: string;
}) {
  const styles = useStyles();
  // Taken off screen mid-drag: a plate still in hand goes back to the tray, and the shelf stops at a weight.
  const letGo = useRef(() => {});
  letGo.current = () => {
    setFlying(null);
    if (slider.held) settle(slider.glide(0, sizes.length), 0);
  };
  /** Lets the shelf go to a place, or to the set's own weight if that isn't the one there. */
  const settle = (to: number, v: number) => {
    const own = sizes.indexOf(rest());
    slider.settle(own < 0 ? to : own, v);
    stage.wake();
  };
  useEffect(() => () => letGo.current(), []);
  const plates = PLATES[unit];
  const step = (box.width - 32) / plates.length;
  const { slab, addOn, max } = STACK[unit];

  // From here on, everything steps through one function, so drags, taps and a screen reader agree.
  // A fast swipe steps again before the last step is drawn, so it counts from `live`.
  const live = useRef(total);
  if (!slider.held) live.current = total;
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
      const small = (plates.at(-1)?.value ?? 1) * 2;
      next = Math.max(0, total + by * small);
    }
    // A typed weight can be past the end of a machine's stack.
    if (by > 0 ? next <= total : next >= total) return Haptic.reject();
    go(next);
  };
  const go = (next: number, sliding = false) => {
    if (next === live.current) return;
    live.current = next;
    if (set(next, sliding)) return Haptic.confirm();
    if (rig.kind === "stack") Haptic.click();
    else Haptic.tick();
  };
  const latest = useRef({ nudge });
  latest.current = { nudge };
  const under = (x: number, y: number) =>
    plateUnder(rig, l, loaded, unit, box, x, y);

  // The big area: pull a plate off, slide the shelf, move the pin.
  const drag = useRef({
    plate: null as ReturnType<typeof under>,
    stepped: 0,
    /** The shelf, its place and the finger's way when the drag began. */
    slider,
    from: 0,
    dx: 0,
    movedMs: 0,
    /** Pulled past an end of the shelf, which buzzes once. */
    past: false,
  });
  const area = usePan({
    origin,
    axis: rig.kind === "pick" ? "x" : rig.kind === "stack" ? "y" : "any",
    claim: (x, y) => rig.kind !== "bar" || under(x, y) !== null,
    onTap: (x, y) => {
      if (rig.kind === "bar") {
        const plate = under(x, y);
        return plate ? take(plate.index) : undefined;
      }
      if (rig.kind === "pick") {
        // On the shelf you take the one you touch. Below it, either side is one step.
        if (y < SHELF_Y + 10) {
          const value = sizes[Math.round(slider.x + (x - l.cx) / SLOT)];
          if (value !== undefined) go(value);
        } else if (Math.abs(x - l.cx) > box.width * 0.2)
          nudge(x > l.cx ? 1 : -1);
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
    onStart: ({ x0, y0, dx }) => {
      drag.current = {
        plate: under(x0, y0),
        stepped: 0,
        slider,
        from: slider.x,
        dx,
        movedMs: Date.now(),
        past: false,
      };
    },
    onMove: ({ dx, dy }) => {
      const d = drag.current;
      if (rig.kind === "bar") {
        const key = d.plate && loaded.keys[d.plate.index];
        if (!d.plate || !key) return;
        const { far, seat } = d.plate;
        stage.hold(far ? farId(key) : key, {
          pos: [seat[0] + dx, seat[1] + dy, seat[2] + 60],
        });
        return;
      }
      if (rig.kind === "pick") {
        // The shelf goes where the finger goes, and the weight nearest the front is the one you have.
        d.movedMs = Date.now();
        // A sync can put another weight on the shelf under the finger. The drag goes on from the one in front.
        if (d.slider !== slider)
          Object.assign(d, { slider, from: slider.x, dx });
        const x = d.from - (dx - d.dx) / SLOT;
        slider.drag(x, sizes.length);
        stage.wake();
        const past = x < -0.6 || x > sizes.length - 0.4;
        if (past && !d.past) Haptic.reject();
        d.past = past;
        go(sizes[slider.glide(0, sizes.length)] ?? total, true);
        return;
      }
      const at = Math.trunc(dy / (l.size * 0.31));
      if (at === d.stepped) return;
      const by = at - d.stepped;
      d.stepped = at;
      latest.current.nudge(by);
    },
    onEnd: ({ dx, dy, vx }, cancelled) => {
      const d = drag.current;
      if (rig.kind === "bar") {
        const key = d.plate && loaded.keys[d.plate.index];
        if (!d.plate || !key) return;
        if (!cancelled && Math.hypot(dx, dy) > 64) take(d.plate.index);
        else stage.release(d.plate.far ? farId(key) : key);
        return;
      }
      if (rig.kind !== "pick") return;
      // A flick carries on along the shelf.
      const flicked = !cancelled && Date.now() - d.movedMs < RESTED_MS;
      const v = flicked ? (-vx * 1000) / SLOT : 0;
      const to = slider.glide(v, sizes.length);
      // A shelf that changed since the finger last moved isn't where the finger left it.
      if (slider.held) go(sizes[to] ?? total);
      settle(to, v);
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
        stage.hold(carried.current.key, {
          pos: carriedAt(carried.current.value, unit, l, x, y, box),
        });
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
          style={[styles.barTag, barNameSpan(rig, l, box)]}
        >
          <Text
            role="small"
            style={styles.barText}
            numberOfLines={1}
            // There's only so much room between the plates.
            adjustsFontSizeToFit
            maxFontSizeMultiplier={1.3}
          >
            {loaded.load.bar} {unit} bar
          </Text>
        </Pressable>
      )}
      {rig.kind === "bar" && (
        <View {...tray} style={styles.tray}>
          {plates.map((spec) => (
            <Pressable
              key={spec.value}
              onPress={() => put(spec.value)}
              accessibilityRole="button"
              accessibilityLabel={`Add ${spec.value} ${unit} each side`}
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
    bottom: TRAY - 14,
    minHeight: 48,
    alignItems: "center",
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
