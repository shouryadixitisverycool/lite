// The touch side of loading a weight. Every drag has a tap that does the same,
// and the weight can still be typed on the deck's number pad.
import type { WeightUnit } from "@lite/core";
import {
  type ComponentRef,
  type ReactNode,
  type RefObject,
  useEffect,
  useRef,
} from "react";
import { ScrollView, View } from "react-native";
import { AT_START } from "@/stage/turn";
import {
  RESTED_MS,
  useDoubleTap,
  useTurnActions,
  useTurnDrag,
} from "@/stage/use-turning";
import { Haptic } from "@/ui/haptic";
import { Icon } from "@/ui/icon";
import { Pressable } from "@/ui/pressable";
import { Text, themedStyles } from "@/ui/theme";
import { spokenSize } from "@/workout/help";
import { type Rig, STACK } from "./load";
import type { V3 } from "./math";
import {
  barNameSpan,
  carriedAt,
  farId,
  type Layout,
  type Loaded,
  type LoaderBox,
  onPin,
  pinStep,
  plateUnder,
  SHELF_Y,
  SLOT,
  slabUnder,
  stackView,
  TRAY,
  trayAt,
  trayFit,
} from "./scene";
import type { Slider } from "./slider";
import { stage } from "./stage";
import { usePan } from "./use-pan";

/** The shelf ends this far below its middle. A drag that starts lower turns the weight in front. */
const SHELF_LOW = 16;

export function Controls({
  rig,
  box,
  loaded,
  unit,
  total,
  shelf: { sizes, slider },
  tray: slid,
  onSlide,
  stepPlates,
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
  help,
}: {
  rig: Rig;
  box: LoaderBox;
  loaded: Loaded;
  unit: WeightUnit;
  total: number;
  shelf: { sizes: readonly number[]; slider: Slider };
  /** How many plates the tray has slid past. */
  tray: Slider;
  onSlide: ((sliding: boolean) => void) | undefined;
  /** The next total up or down the plates can make. */
  stepPlates: (total: number, by: 1 | -1) => number;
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
  /** The weight is help. */
  help: boolean;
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
  const plates = rig.kind === "bar" ? rig.plates : [];
  const { step, slides } = trayFit(plates.length, box);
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
    else next = stepPlates(total, by > 0 ? 1 : -1);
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
    plateUnder(rig, l, loaded, unit, box, x, y, stage.view());
  const turn = useTurnDrag(stage.turning);
  const { actions, seen, act } = useTurnActions(stage.turning);
  const tapped = useDoubleTap(() => stage.turning.home());
  /** The weight before the last tap on the stack. */
  const before = useRef(total);
  /** The plate the last tap took off the bar. */
  const taken = useRef<number | null>(null);
  /** False when it did nothing. On the bar's name only a plate right under the finger counts. */
  const tapBar = (x: number, y: number, name = false) => {
    const near = under(x, y);
    const plate = name && !near?.hit ? null : near;
    const { touched } = stage.turn;
    // Seen end on, plates cover most of a turned bar, so a double tap on them counts too. The plate its first tap took goes back on.
    if (tapped(x, y) && touched && (!name || taken.current !== null)) {
      if (taken.current !== null) put(taken.current);
      taken.current = null;
      return true;
    }
    taken.current = plate ? (loaded.load.plates[plate.index] ?? null) : null;
    if (plate) take(plate.index);
    return plate !== null;
  };

  // The big area: pull a plate off, slide the shelf, move the pin. A drag that
  // starts beside those turns the equipment.
  const drag = useRef({
    turns: false,
    /** The plate's place on the screen when the drag began, before perspective. */
    seat: [0, 0, 0] as V3,
    /** How far the pin goes for one slab. */
    pin: 1,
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
    axis: "any",
    onTap: (x, y) => {
      if (rig.kind === "bar") return void tapBar(x, y);
      if (rig.kind === "pick") {
        // On the shelf you take the one you touch. Below it, either side is one step.
        if (y < SHELF_Y + 10) {
          const value = sizes[Math.round(slider.x + (x - l.cx) / SLOT)];
          if (value !== undefined) go(value);
        } else if (Math.abs(x - l.cx) > box.width * 0.2)
          nudge(x > l.cx ? 1 : -1);
        else tapped(x, y);
        return;
      }
      const v = stackView(l, unit, total);
      const best = slabUnder(l, unit, total, box, x, y, stage.view());
      // The stack fills most of the view, so a double tap on it counts too. Its first tap picked a weight.
      const { touched } = stage.turn;
      if (tapped(x, y) && touched) return go(before.current);
      before.current = live.current;
      if (best === null) return;
      const by = best - v.count;
      // Down counts the add-on as a step.
      if (by !== 0) latest.current.nudge(by < 0 && v.extra > 0 ? by - 1 : by);
    },
    onStart: (m) => {
      const { x0, y0, dx } = m;
      const view = stage.view();
      const plate = under(x0, y0);
      const works =
        rig.kind === "bar"
          ? plate !== null
          : rig.kind === "pick"
            ? y0 < SHELF_Y + SHELF_LOW
            : onPin(l, unit, total, box, x0, y0, view);
      drag.current = {
        turns: !works,
        seat: plate ? view.turned(plate.seat) : [0, 0, 0],
        pin: pinStep(l, box, view),
        plate,
        stepped: 0,
        slider,
        from: slider.x,
        dx,
        movedMs: Date.now(),
        past: false,
      };
      if (!works) turn.onStart(m);
    },
    onMove: (m) => {
      const { dx, dy } = m;
      const d = drag.current;
      if (d.turns) return turn.onMove(m);
      if (rig.kind === "bar") {
        const key = d.plate && loaded.keys[d.plate.index];
        if (!d.plate || !key) return;
        const { seat } = d;
        stage.hold(d.plate.far ? farId(key) : key, {
          pos: stage
            .view()
            .unturned([seat[0] + dx, seat[1] + dy, seat[2] + 60]),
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
      const at = Math.trunc(dy / d.pin);
      if (at === d.stepped) return;
      const by = at - d.stepped;
      d.stepped = at;
      latest.current.nudge(by);
    },
    onEnd: (m, cancelled) => {
      const { dx, dy, vx } = m;
      const d = drag.current;
      if (d.turns) return turn.onEnd(m, cancelled);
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

  // A finger on it stops a glide, so it gets the plate it lands on.
  const catches = () => stage.turning.stop();

  // The tray: pick a plate up and carry it to the bar.
  const carried = useRef<{ key: string; value: number } | null>(null);
  const tray = usePan({
    origin,
    axis: "any",
    // Sideways slides a tray that has more than fits.
    claim: (_x, _y, dx, dy) => !slides || -dy > Math.abs(dx) * 0.6,
    onStart: ({ x0 }) => {
      const at = (x0 - 16) / step + (slides ? slid.x : 0);
      const value = plates[Math.floor(at)];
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

  const places = plates.map((value) => (
    <Pressable
      key={value}
      onPress={() => put(value)}
      accessibilityRole="button"
      accessibilityLabel={`Add ${value} ${unit} each side`}
      style={slides ? { width: step } : styles.flex}
    >
      {!Number.isInteger(value) && (
        <Text
          role="small"
          style={styles.decimal}
          numberOfLines={1}
          adjustsFontSizeToFit
          maxFontSizeMultiplier={1.1}
        >
          {value}
        </Text>
      )}
    </Pressable>
  ));

  return (
    <>
      <View
        {...area}
        onTouchStart={catches}
        style={[styles.area, { height: box.height - TRAY }]}
        accessible
        accessibilityRole="adjustable"
        accessibilityLabel="Weight"
        accessibilityValue={{
          text: [
            help && Number(exact) !== 0
              ? spokenSize(exact, unit, true)
              : `${exact} ${unit}`,
            ...(seen === AT_START ? [] : [seen]),
          ].join(", "),
        }}
        accessibilityActions={[
          { name: "increment" },
          { name: "decrement" },
          ...actions,
        ]}
        onAccessibilityAction={(e) => {
          const a = e.nativeEvent.actionName;
          if (a === "increment") nudge(1);
          else if (a === "decrement") nudge(-1);
          else act(e);
        }}
      />
      {rig.kind === "bar" && (
        // On a turned bar a plate can be here. A drag that starts on the name is for what's under it.
        <View
          {...area}
          onTouchStart={catches}
          style={[styles.barTag, barNameSpan(rig, l, box)]}
        >
          <Pressable
            onPress={(e) => {
              const { pageX = 0, pageY = 0 } = e?.nativeEvent ?? {};
              const o = origin.current;
              if (!tapBar(pageX - o.x, pageY - o.y, true)) cycleBar();
            }}
            // With one bar it only says which.
            disabled={rig.bars.length === 1}
            accessibilityRole={rig.bars.length === 1 ? "text" : "button"}
            accessibilityLabel={`${loaded.load.bar} ${unit} bar`}
            {...(rig.bars.length > 1 && { accessibilityHint: "Swaps the bar" })}
            style={styles.barName}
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
        </View>
      )}
      {rig.kind === "bar" && (
        <View {...tray} style={[styles.tray, slides && styles.trayWide]}>
          {slides ? (
            <SlidingTray
              key={plates.join(" ")}
              slid={slid}
              step={step}
              onSlide={onSlide}
            >
              {places}
            </SlidingTray>
          ) : (
            places
          )}
        </View>
      )}
      {(rig.kind === "pick" || rig.kind === "stack") && (
        <View style={styles.steps}>
          <Step
            icon="remove"
            label={help ? "Less help" : "Lighter"}
            onPress={() => nudge(-1)}
          />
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
          <Step
            icon="add"
            label={help ? "More help" : "Heavier"}
            onPress={() => nudge(1)}
          />
        </View>
      )}
    </>
  );
}

/** The touch side of a tray that slides. The phone scrolls it, a screen reader too, and the plates in 3D follow. */
function SlidingTray({
  slid,
  step,
  onSlide,
  children,
}: {
  slid: Slider;
  step: number;
  /** The scroll takes the touch away, so it says itself that a finger is on it. */
  onSlide: ((sliding: boolean) => void) | undefined;
  children: ReactNode[];
}) {
  const styles = useStyles();
  const scroll = useRef<ComponentRef<typeof ScrollView>>(null);
  const follow = (x: number) => {
    slid.drag(x / step, children.length);
    // The phone brings it to a stop by itself.
    slid.settle(slid.x);
    stage.wake();
  };
  return (
    <ScrollView
      ref={scroll}
      horizontal
      bounces={false}
      overScrollMode="never"
      showsHorizontalScrollIndicator={false}
      scrollEventThrottle={16}
      onScrollBeginDrag={() => onSlide?.(true)}
      onScrollEndDrag={() => onSlide?.(false)}
      onScroll={(e) => follow(e.nativeEvent.contentOffset.x)}
      // Back from your figure, it's where you left it.
      onContentSizeChange={() =>
        scroll.current?.scrollTo({ x: slid.x * step, animated: false })
      }
      contentContainerStyle={styles.sliding}
    >
      {children}
    </ScrollView>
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
  decimal: {
    position: "absolute",
    bottom: 1,
    left: 0,
    right: 0,
    textAlign: "center",
    color: c.primary,
    fontWeight: "600",
  },
  area: { position: "absolute", left: 0, right: 0, top: 0 },
  barTag: {
    position: "absolute",
    bottom: TRAY - 14,
  },
  barName: {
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
  trayWide: { left: 0, right: 0 },
  sliding: { paddingHorizontal: 16 },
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
