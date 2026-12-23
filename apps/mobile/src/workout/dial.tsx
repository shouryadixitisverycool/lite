// A number you change by dragging it. Up is more. The arrows do the same for a
// tap or a hold, and tapping the number opens a pad to type it.
import { useCallback, useEffect, useRef, useState } from "react";
import { PanResponder, Pressable, StyleSheet, View } from "react-native";
import { Haptic } from "@/ui/haptic";
import { Icon } from "@/ui/icon";
import { Bar, Press, Sheet, T, useRoom } from "@/ui/kit";
import { type PadState, padPress, repeatDelayMs } from "@/ui/stepper-logic";

/** Finger travel for one step. Far enough apart for a shaky, sweaty hand. */
const STEP_PX = 17;

export interface DialProps {
  /** What it is, for screen readers: "Weight in kg". */
  name: string;
  value: number;
  /** True when the number is only suggested, waiting for you to accept it. */
  suggested: boolean;
  /** Where a suggested number comes from. */
  from?: "last time" | "your last set" | undefined;
  unit: string;
  /** A second line under the unit, like plates per side. */
  aside?: string | null | undefined;
  format(value: number): string;
  /** The value `n` steps from `value`, clamped. */
  step(value: number, n: number): number;
  /** Which tick a change makes. */
  feel(from: number, to: number): "tick" | "click" | "confirm";
  /** Saves it. The dial shows its own number until this settles. */
  onCommit(value: number): unknown;
  /** Where the first step lands when there is no number yet, like the set before. */
  start?: number | undefined;
  /** Opens the pad each time this goes up. */
  ask?: number | undefined;
  /** Turns typed text into a value, or null when it isn't one. */
  parse(text: string): number | null;
  decimal: boolean;
}

export function Dial(props: DialProps) {
  const room = useRoom();
  const [draft, setDraft] = useState<number | null>(null);
  const [typing, setTyping] = useState(false);
  const live = useRef(props);
  live.current = props;
  const now = useRef(props.value);
  const base = useRef(props.value);
  if (draft === null) now.current = props.value;
  const saves = useRef(0);
  const saving = useRef(false);
  const { ask = 0 } = props;
  useEffect(() => {
    if (ask > 0) setTyping(true);
  }, [ask]);

  const set = (next: number) => {
    if (next === now.current) return;
    Haptic[live.current.feel(now.current, next)]();
    now.current = next;
    setDraft(next);
  };
  /** `typed` saves the number even when it's the one suggested, like a 0 for no weight. */
  const commit = (typed = false) => {
    const value = now.current;
    const same = value === live.current.value && !saving.current;
    if (same && !(typed && live.current.suggested)) return setDraft(null);
    const mine = ++saves.current;
    saving.current = true;
    // Only the last save ends the draft, so quick taps never fall back to an older number.
    void Promise.resolve(live.current.onCommit(value)).then(() => {
      if (mine !== saves.current) return;
      saving.current = false;
      if (now.current === value) setDraft(null);
    });
  };
  /** `n` steps from `from`. With no number yet, the first step lands on `start`. */
  const stepFrom = (from: number, n: number) => {
    const { start, suggested, step, value } = live.current;
    if (from !== 0 || value !== 0 || !suggested || !start || n === 0)
      return step(from, n);
    return step(start, n > 0 ? n - 1 : n + 1);
  };
  const stepRef = useRef(stepFrom);
  stepRef.current = stepFrom;
  const setRef = useRef(set);
  setRef.current = set;
  const commitRef = useRef(commit);
  commitRef.current = commit;
  const pan = useRef(
    PanResponder.create({
      onMoveShouldSetPanResponder: (_, g) =>
        Math.abs(g.dy) > 6 && Math.abs(g.dy) > Math.abs(g.dx),
      onPanResponderGrant: () => {
        base.current = now.current;
      },
      onPanResponderMove: (_, g) =>
        setRef.current(
          stepRef.current(base.current, Math.round(-g.dy / STEP_PX)),
        ),
      onPanResponderRelease: () => commitRef.current(),
      onPanResponderTerminate: () => commitRef.current(),
      onPanResponderTerminationRequest: () => false,
    }),
  ).current;

  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const stop = useCallback(() => {
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = null;
  }, []);
  useEffect(() => stop, [stop]);
  const hold = (n: 1 | -1) => {
    let fired = 0;
    const go = () => {
      setRef.current(stepRef.current(now.current, n));
      timer.current = setTimeout(go, fired === 0 ? 380 : repeatDelayMs(fired));
      fired++;
    };
    stop();
    go();
  };
  const arrow = (n: 1 | -1) => (
    <Pressable
      onPressIn={() => hold(n)}
      onPressOut={() => {
        stop();
        commit();
      }}
      style={styles.arrow}
      accessible={false}
      importantForAccessibility="no-hide-descendants"
      testID={`${props.name} ${n === 1 ? "more" : "less"}`}
    >
      <Icon
        name={n === 1 ? "up" : "down"}
        size={26}
        color={room.ink}
        weight={3}
      />
    </Pressable>
  );

  const shown = draft ?? props.value;
  const text = props.format(shown);
  const soft = props.suggested && draft === null;
  /** Nothing typed, and nothing from last time either. */
  const empty = soft && props.value === 0;
  return (
    <View style={[styles.dial, { backgroundColor: room.pad }]}>
      <View {...pan.panHandlers}>
        {arrow(1)}
        <Pressable
          onPress={() => {
            Haptic.tick();
            setTyping(true);
          }}
          style={styles.number}
          accessibilityRole="adjustable"
          accessibilityLabel={props.name}
          accessibilityHint="Double tap to type"
          accessibilityValue={{
            text: empty
              ? "Not set"
              : soft
                ? `${text}, from ${props.from ?? "last time"}`
                : text,
          }}
          accessibilityActions={[
            { name: "increment" },
            { name: "decrement" },
            { name: "activate" },
          ]}
          onAccessibilityAction={(e) => {
            const a = e.nativeEvent.actionName;
            if (a === "activate") return setTyping(true);
            set(stepFrom(now.current, a === "increment" ? 1 : -1));
            commit();
          }}
        >
          <T
            as="huge"
            tone={soft ? "soft" : "ink"}
            numberOfLines={1}
            maxFontSizeMultiplier={1}
            style={{
              fontSize:
                text.length > 4
                  ? 34
                  : text.length > 3
                    ? 40
                    : text.length > 2
                      ? 48
                      : 60,
            }}
          >
            {text}
          </T>
          <View style={styles.unit}>
            {soft && !empty && (
              <Icon
                name={props.from === "your last set" ? "same" : "clock"}
                size={14}
                color={room.soft}
              />
            )}
            <T as="small" tone="soft">
              {[props.unit, props.aside].filter(Boolean).join("  ")}
            </T>
          </View>
        </Pressable>
        {arrow(-1)}
      </View>
      {/* Outside the part you drag, or a finger that slips on a key would turn the dial. */}
      <Pad
        open={typing}
        title={props.name}
        initial={text}
        decimal={props.decimal}
        onClose={() => setTyping(false)}
        onDone={(t) => {
          setTyping(false);
          const v = props.parse(t);
          if (v === null) return;
          set(v);
          commit(true);
        }}
      />
    </View>
  );
}

/** Big keys, never the system keyboard. */
function Pad({
  open,
  title,
  initial,
  decimal,
  onClose,
  onDone,
}: {
  open: boolean;
  title: string;
  initial: string;
  decimal: boolean;
  onClose: () => void;
  onDone: (text: string) => void;
}) {
  const room = useRoom();
  const [pad, setPad] = useState<PadState>({ draft: initial, fresh: true });
  // biome-ignore lint/correctness/useExhaustiveDependencies: starts over each time it opens
  useEffect(() => {
    if (open) setPad({ draft: initial === "–" ? "" : initial, fresh: true });
  }, [open]);
  // No weight is a weight of 0. No reps isn't a set, so that waits for a number.
  const blank = decimal ? "0" : "";
  const keys = [
    "1",
    "2",
    "3",
    "4",
    "5",
    "6",
    "7",
    "8",
    "9",
    decimal ? "." : "",
    "0",
    "⌫",
  ];
  return (
    <Sheet visible={open} onClose={onClose} title={title}>
      <T
        as="huge"
        tone={pad.fresh ? "soft" : "ink"}
        style={{ textAlign: "center" }}
        accessibilityLiveRegion="polite"
      >
        {pad.draft || blank || "–"}
      </T>
      <View style={styles.keys}>
        {keys.map((k) =>
          k === "" ? (
            <View key="gap" style={styles.key} />
          ) : (
            <View key={k} style={styles.key}>
              <Press
                label={k === "⌫" ? "Delete" : k === "." ? "Point" : k}
                onPress={() => setPad((p) => padPress(p, k))}
                style={[styles.keyFace, { backgroundColor: room.pad }]}
              >
                {k === "⌫" ? (
                  <Icon name="back" color={room.ink} />
                ) : (
                  <T as="big">{k}</T>
                )}
              </Press>
            </View>
          ),
        )}
      </View>
      <Bar
        icon="check"
        label="Set"
        haptic={null}
        onPress={() => {
          const text = pad.draft || blank;
          Haptic[text ? "confirm" : "refuse"]();
          if (text) onDone(text);
        }}
      />
    </Sheet>
  );
}

const styles = StyleSheet.create({
  dial: {
    flex: 1,
    borderRadius: 32,
    alignItems: "stretch",
    overflow: "hidden",
  },
  arrow: { height: 42, alignItems: "center", justifyContent: "center" },
  number: { alignItems: "center", justifyContent: "center", height: 82 },
  unit: { flexDirection: "row", alignItems: "center", gap: 4, height: 18 },
  keys: { flexDirection: "row", flexWrap: "wrap" },
  key: { width: "33.33%", padding: 4 },
  keyFace: {
    height: 62,
    borderRadius: 24,
    alignItems: "center",
    justifyContent: "center",
  },
});
