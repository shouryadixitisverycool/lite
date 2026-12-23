// Building a face: a big head you can turn, a row of parts, and pictures to tap.
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { ScrollView, type ScrollViewInstance, View } from "react-native";
import {
  GestureDetector,
  type PanGestureActiveEvent,
  usePanGesture,
} from "react-native-gesture-handler";
import type { Scene } from "@/stage/engine";
import type { Person } from "@/stage/people";
import { stage } from "@/stage/stage";
import { Haptic } from "@/ui/haptic";
import { Pressable } from "@/ui/pressable";
import { themedStyles, useColors } from "@/ui/theme";
import {
  countOf,
  dress,
  type Field,
  type Look,
  REACH,
  STARTERS,
  surprise,
} from "./look";
import {
  BEARDS,
  BROWS,
  EYE_COLORS,
  EYES,
  GLASSES,
  HAIR_COLORS,
  HAIRS,
  MARKS,
  MOUTHS,
  NOSES,
  SHAPES,
  SKINS,
} from "./parts";
import { usePageRoom } from "./room";
import {
  BrowTile,
  EyeTile,
  type Glyph,
  GlyphIcon,
  HeadTile,
  MouthTile,
} from "./tiles";

export type Tab =
  | "faces"
  | "head"
  | "hair"
  | "eyes"
  | "brows"
  | "nose"
  | "mouth"
  | "beard"
  | "extras";
type Rail = readonly [Field, "height" | "size" | "apart", string];
interface TabSpec {
  label: string;
  /** Camera height, where it looks, and how far the head turns. */
  view: readonly [height: number, y: number, yaw: number];
  colors?: readonly [Field, readonly (readonly [string, string])[]];
  rails?: readonly Rail[];
  /** What a finger moving up and down on the face moves. */
  up?: Field;
}
const TABS: Record<Tab, TabSpec> = {
  faces: { label: "Faces", view: [0.4, 1.66, 0.2] },
  head: {
    label: "Head and skin",
    view: [0.37, 1.67, 0],
    colors: [
      "skin",
      SKINS.map((s, i) => [`Skin ${i + 1} of ${SKINS.length}`, s]),
    ],
  },
  hair: {
    label: "Hair",
    view: [0.4, 1.68, 0.45],
    colors: ["hairColor", HAIR_COLORS],
  },
  eyes: {
    label: "Eyes",
    view: [0.37, 1.685, 0],
    colors: ["eyeColor", EYE_COLORS],
    up: "eyesUp",
    rails: [
      ["eyesUp", "height", "Eye height"],
      ["eyesBig", "size", "Eye size"],
      ["eyesApart", "apart", "Space between eyes"],
    ],
  },
  brows: {
    label: "Eyebrows",
    view: [0.37, 1.685, 0],
    up: "browsUp",
    rails: [
      ["browsUp", "height", "Eyebrow height"],
      ["browsBig", "size", "Eyebrow weight"],
    ],
  },
  nose: {
    label: "Nose",
    view: [0.37, 1.685, 0.6],
    up: "noseBig",
    rails: [["noseBig", "size", "Nose size"]],
  },
  mouth: {
    label: "Mouth",
    view: [0.37, 1.68, 0],
    up: "mouthUp",
    rails: [
      ["mouthUp", "height", "Mouth height"],
      ["mouthBig", "size", "Mouth size"],
    ],
  },
  beard: {
    label: "Beard",
    view: [0.37, 1.68, 0.4],
    colors: ["hairColor", HAIR_COLORS],
  },
  extras: { label: "Glasses and marks", view: [0.37, 1.685, 0.3] },
};
const SUNGLASSES = GLASSES.length - 1;
/** The part each tab's tiles choose. */
const PART: Partial<Record<Tab, Field>> = {
  head: "shape",
  hair: "hair",
  eyes: "eyes",
  brows: "brows",
  nose: "nose",
  mouth: "mouth",
  beard: "beard",
  extras: "glasses",
};
const ORDER = Object.keys(TABS) as Tab[];

export function usePicker(first: Look) {
  const [past, setPast] = useState<readonly Look[]>([]);
  const [look, setLook] = useState(first);
  return {
    look,
    canUndo: past.length > 0,
    set: (next: Partial<Look>) => {
      // Tapping what is already chosen shouldn't cost an undo.
      if (Object.entries(next).every(([k, v]) => look[k as Field] === v))
        return;
      setPast((p) => [...p.slice(-49), look]);
      setLook({ ...look, ...next });
    },
    /** Starts again from here, with nothing to undo. */
    reset: (to: Look) => {
      setPast([]);
      setLook(to);
    },
    undo: () => {
      const last = past.at(-1);
      if (last) setLook(last);
      setPast((p) => p.slice(0, -1));
    },
  };
}
export type Picker = ReturnType<typeof usePicker>;

/** Memoized, since a new scene re-aims the camera. */
export function useFaceScene(
  base: Person,
  look: Look,
  tab: Tab,
  inset: { top: number; bottom: number },
): Scene {
  const room = usePageRoom();
  const { top, bottom } = inset;
  return useMemo(() => {
    const [height, y, yaw] = TABS[tab].view;
    // Dark lenses come off while you pick what is behind them.
    const hides =
      look.glasses === SUNGLASSES && (tab === "eyes" || tab === "brows");
    const person = dress(base, hides ? { ...look, glasses: 0 } : look);
    return {
      figures: [{ id: "me", person, at: [0, 0], yaw }],
      camera: { at: [0.06 * Math.sin(yaw), y, 0], height, pitch: 0.02 },
      room,
      inset: { top, bottom },
      floor: { radius: 0 },
    };
  }, [base, look, tab, room, top, bottom]);
}

/** Sideways turns the head. Up and down moves the part that is open. */
export function FaceTouch({ picker, tab }: { picker: Picker; tab: Tab }) {
  const from = useRef({ x: 0, y: 0, steps: 0, value: 0, up: false });
  const { up } = TABS[tab];
  const pan = usePanGesture({
    runOnJS: true,
    testID: "face-drag",
    minDistance: 8,
    onActivate: (e: PanGestureActiveEvent) => {
      from.current = {
        x: e.translationX,
        y: e.translationY,
        steps: 0,
        value: up ? picker.look[up] : 0,
        up: !!up && Math.abs(e.translationY) > Math.abs(e.translationX),
      };
    },
    onUpdate: (e: PanGestureActiveEvent) => {
      const f = from.current;
      if (!f.up || !up) {
        stage.spinBy("me", (e.translationX - f.x) * 0.011);
        f.x = e.translationX;
        return;
      }
      const steps = Math.round((f.y - e.translationY) / 16);
      if (steps === f.steps) return;
      f.steps = steps;
      const next = Math.max(0, Math.min(REACH * 2, f.value + steps));
      if (next === picker.look[up]) return;
      Haptic.tick();
      picker.set({ [up]: next });
    },
    onDeactivate: () => {
      if (from.current.up) return;
      // Only hair has something to see at the back.
      if (tab === "hair") stage.release("me", 0);
      else stage.unspin("me");
    },
  });
  return (
    <GestureDetector gesture={pan} touchAction="none">
      <View
        style={{ flex: 1 }}
        collapsable={false}
        accessible
        accessibilityRole="image"
        accessibilityLabel="Your face"
      />
    </GestureDetector>
  );
}

/** Surprise me, and the way back. */
export function Dice({ picker }: { picker: Picker }) {
  const c = useColors();
  const styles = useStyles();
  return (
    <View style={styles.dice}>
      <Pressable
        haptic="tick"
        disabled={!picker.canUndo}
        onPress={picker.undo}
        accessibilityRole="button"
        accessibilityLabel="Undo"
        accessibilityState={{ disabled: !picker.canUndo }}
        style={[styles.round, !picker.canUndo && { opacity: 0 }]}
      >
        <GlyphIcon name="undo" color={c.text} />
      </Pressable>
      <Pressable
        haptic="none"
        onPress={() => {
          Haptic.click();
          stage.spinBy("me", -0.55);
          stage.unspin("me");
          picker.set(surprise(picker.look));
        }}
        accessibilityRole="button"
        accessibilityLabel="Surprise me"
        testID="surprise"
        style={styles.round}
      >
        <GlyphIcon name="dice" color={c.text} />
      </Pressable>
    </View>
  );
}

export function Tray({
  picker,
  tab,
  onTab,
}: {
  picker: Picker;
  tab: Tab;
  onTab: (t: Tab) => void;
}) {
  const styles = useStyles();
  const c = useColors();
  const { look } = picker;
  const set = (next: Partial<Look>) => {
    if (tab !== "hair") stage.unspin("me");
    picker.set(next);
  };
  const spec = TABS[tab];
  // Nine tabs don't fit, so the open one and its neighbours scroll into view.
  const strip = useRef<ScrollViewInstance>(null);
  useEffect(() => {
    strip.current?.scrollTo({ x: Math.max(0, ORDER.indexOf(tab) - 4) * 50 });
  }, [tab]);
  // Opens each row at the chosen tile, one in from the edge.
  const field = PART[tab];
  const start = useRef({ tab: "" as string, x: 0 });
  if (start.current.tab !== tab)
    start.current = {
      tab,
      x: field ? Math.max(0, look[field] - 1) * 88 : 0,
    };
  const row = useRef<ScrollViewInstance>(null);
  useEffect(() => {
    if (tab) row.current?.scrollTo({ x: start.current.x, animated: false });
  }, [tab]);
  const iris = EYE_COLORS[look.eyeColor]?.[1] ?? "#000";
  // Dark hair on a dark tile would vanish, so tiles have one middle grey in both modes.
  const ink = "#1B1614";
  const tile = (field: Field, i: number, label: string, art: ReactNode) => (
    <Tile
      key={`${field}${i}`}
      id={`${field}-${i}`}
      label={label}
      on={look[field] === i}
      onPress={() => set({ [field]: i })}
    >
      {art}
    </Tile>
  );
  const heads = (field: Field, names: readonly string[]) =>
    names.map((name, i) =>
      tile(field, i, name, <HeadTile name={`${field}${i}`} />),
    );
  const art: Record<Tab, () => ReactNode> = {
    faces: () =>
      STARTERS.map((s, i) => (
        <Tile
          // biome-ignore lint/suspicious/noArrayIndexKey: the list never changes.
          key={i}
          id={`faces-${i}`}
          label={`Face ${i + 1} of ${STARTERS.length}`}
          on={Object.entries(s).every(
            ([k, v]) => k === "figure" || look[k as Field] === v,
          )}
          onPress={() => set({ ...s, figure: look.figure })}
        >
          <HeadTile name={`face${look.figure}${i}`} size={72} />
        </Tile>
      )),
    head: () =>
      heads(
        "shape",
        SHAPES.map((s) => s[0]),
      ),
    hair: () =>
      heads(
        "hair",
        HAIRS.map((s) => s[0]),
      ),
    eyes: () =>
      EYES.map(([name, eye], i) =>
        tile("eyes", i, name, <EyeTile eye={eye} iris={iris} ink={ink} />),
      ),
    brows: () =>
      BROWS.map(([name, brow], i) =>
        tile("brows", i, name, <BrowTile brow={brow} ink={ink} />),
      ),
    nose: () =>
      heads(
        "nose",
        NOSES.map((s) => s[0]),
      ),
    mouth: () =>
      MOUTHS.map(([name, mouth], i) =>
        tile("mouth", i, name, <MouthTile mouth={mouth} />),
      ),
    beard: () =>
      heads(
        "beard",
        BEARDS.map((s) => s[0]),
      ),
    extras: () => (
      <>
        {heads("glasses", GLASSES)}
        {MARKS.slice(1).map(([name], i) => (
          <Tile
            key={name}
            id={`marks-${i + 1}`}
            label={name}
            on={look.marks === i + 1}
            onPress={() => set({ marks: look.marks === i + 1 ? 0 : i + 1 })}
          >
            <HeadTile name={`marks${i + 1}`} />
          </Tile>
        ))}
      </>
    ),
  };
  return (
    <View style={[styles.tray, { height: trayHeight(tab) }]}>
      <ScrollView
        ref={strip}
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.tabs}
        accessibilityRole="tablist"
      >
        {ORDER.map((t) => (
          <Pressable
            key={t}
            haptic="tick"
            onPress={() => {
              stage.unspin("me");
              onTab(t);
            }}
            accessibilityRole="tab"
            accessibilityLabel={TABS[t].label}
            accessibilityState={{ selected: t === tab }}
            testID={`tab-${t}`}
            style={[styles.tab, t === tab && styles.tabOn]}
          >
            <GlyphIcon
              name={t as Glyph}
              color={t === tab ? c.onPrimary : c.text}
            />
          </Pressable>
        ))}
      </ScrollView>
      <ScrollView
        key={tab}
        ref={row}
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.tiles}
      >
        {art[tab]()}
      </ScrollView>
      <View style={styles.under}>
        {spec.colors && (
          <ScrollView
            horizontal
            style={styles.colorRow}
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.colors}
          >
            {spec.colors[1].map(([name, color], i) => {
              const field = (spec.colors as NonNullable<TabSpec["colors"]>)[0];
              const on = look[field] === i;
              return (
                <Pressable
                  key={name}
                  haptic="tick"
                  onPress={() => set({ [field]: i })}
                  accessibilityRole="button"
                  accessibilityLabel={name}
                  accessibilityState={{ selected: on }}
                  testID={`${field}-${i}`}
                  style={styles.swatch}
                >
                  <View style={[styles.ring, on && { borderColor: c.text }]}>
                    <View style={[styles.dot, { backgroundColor: color }]} />
                  </View>
                </Pressable>
              );
            })}
          </ScrollView>
        )}
        {spec.rails && (
          <View style={styles.rails}>
            {spec.rails.map(([field, icon, label]) => (
              <Steps
                key={field}
                icon={icon}
                label={label}
                value={look[field]}
                count={countOf(field)}
                onChange={(v) => set({ [field]: v })}
                id={field}
              />
            ))}
          </View>
        )}
      </View>
    </View>
  );
}

function Tile({
  id,
  label,
  on,
  onPress,
  children,
}: {
  id: string;
  label: string;
  on: boolean;
  onPress: () => void;
  children: ReactNode;
}) {
  const styles = useStyles();
  return (
    <Pressable
      haptic="tick"
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ selected: on }}
      testID={id}
      style={[styles.tile, on && styles.tileOn]}
    >
      {children}
    </Pressable>
  );
}

/** Seven stops. Tap one side of the picture to go a step that way. */
function Steps({
  id,
  icon,
  label,
  value,
  count,
  onChange,
}: {
  id: string;
  icon: Glyph;
  label: string;
  value: number;
  count: number;
  onChange: (v: number) => void;
}) {
  const styles = useStyles();
  const c = useColors();
  const go = (d: number) => {
    const next = Math.max(0, Math.min(count - 1, value + d));
    if (next === value) return Haptic.reject();
    Haptic.tick();
    onChange(next);
  };
  return (
    <View
      style={styles.steps}
      accessible
      accessibilityRole="adjustable"
      accessibilityLabel={label}
      accessibilityValue={{ min: 1, max: count, now: value + 1 }}
      accessibilityActions={[{ name: "increment" }, { name: "decrement" }]}
      onAccessibilityAction={(e) =>
        go(e.nativeEvent.actionName === "increment" ? 1 : -1)
      }
    >
      <Pressable
        onPress={() => go(-1)}
        testID={`${id}-less`}
        style={styles.step}
      >
        <View style={[styles.minus, { backgroundColor: c.text }]} />
      </Pressable>
      <View style={styles.middle}>
        <GlyphIcon name={icon} color={c.text} size={20} />
        <View style={styles.pips}>
          {Array.from({ length: count }, (_, i) => i).map((i) => (
            <View
              key={i}
              style={[
                styles.pip,
                { backgroundColor: i === value ? c.text : c.line },
              ]}
            />
          ))}
        </View>
      </View>
      <Pressable
        onPress={() => go(1)}
        testID={`${id}-more`}
        style={styles.step}
      >
        <View style={[styles.minus, { backgroundColor: c.text }]} />
        <View
          style={[styles.minus, styles.plus, { backgroundColor: c.text }]}
        />
      </Pressable>
    </View>
  );
}

/** Eyes have both colours and sizes, so they get a second row. */
export const trayHeight = (tab: Tab) =>
  48 + 8 + 80 + 12 + 56 + 8 + (TABS[tab].colors && TABS[tab].rails ? 56 : 0);
const useStyles = themedStyles((c, dark) => ({
  dice: {
    position: "absolute",
    right: 16,
    left: 16,
    bottom: 12,
    flexDirection: "row",
    justifyContent: "space-between",
  },
  round: {
    width: 52,
    height: 52,
    borderRadius: 26,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: dark ? c.secondary : c.surface,
  },
  tray: { backgroundColor: c.background, paddingTop: 0 },
  tabs: { paddingHorizontal: 12, gap: 2 },
  tab: {
    width: 48,
    height: 48,
    borderRadius: 12,
    alignItems: "center",
    justifyContent: "center",
  },
  tabOn: { backgroundColor: c.primary },
  tiles: { paddingHorizontal: 16, paddingTop: 8, gap: 8 },
  tile: {
    width: 80,
    height: 80,
    borderRadius: 14,
    borderWidth: 3,
    borderColor: "transparent",
    backgroundColor: dark ? "#8C8782" : "#D5D0CA",
    alignItems: "center",
    justifyContent: "center",
    overflow: "hidden",
  },
  tileOn: { borderColor: c.text },
  under: { marginTop: 12, minHeight: 56, justifyContent: "center" },
  colorRow: { height: 56, flexGrow: 0 },
  colors: { paddingHorizontal: 12, flexGrow: 1, alignItems: "center" },
  swatch: {
    width: 44,
    height: 48,
    alignItems: "center",
    justifyContent: "center",
  },
  ring: {
    width: 40,
    height: 40,
    borderRadius: 20,
    borderWidth: 2.5,
    borderColor: "transparent",
    alignItems: "center",
    justifyContent: "center",
  },
  dot: {
    width: 30,
    height: 30,
    borderRadius: 15,
    borderWidth: 1,
    borderColor: dark ? "#FFFFFF33" : "#00000022",
  },
  rails: { flexDirection: "row", gap: 8, paddingHorizontal: 16 },
  steps: {
    flex: 1,
    maxWidth: 176,
    height: 52,
    flexDirection: "row",
    alignItems: "center",
    borderRadius: 12,
    backgroundColor: dark ? c.surface : c.secondary,
  },
  step: {
    flex: 1,
    minWidth: 34,
    height: 52,
    alignItems: "center",
    justifyContent: "center",
  },
  middle: { alignItems: "center", gap: 5 },
  pips: { flexDirection: "row", gap: 2 },
  pip: { width: 4, height: 4, borderRadius: 2 },
  minus: { width: 13, height: 2, borderRadius: 1 },
  plus: { position: "absolute", transform: [{ rotate: "90deg" }] },
}));
