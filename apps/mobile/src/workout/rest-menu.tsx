import type { RestTimer, SideName } from "@lite/core";
import {
  type ComponentProps,
  type ReactNode,
  useEffect,
  useRef,
  useState,
} from "react";
import { View } from "react-native";
import { Pressable } from "@/ui/pressable";
import { Text, themedStyles } from "@/ui/theme";
import { announce } from "./announce";
import { MenuSheet } from "./menu-sheet";
import { pickedRest, useRestTick } from "./rest-bar";
import { RestDial, STEP } from "./rest-dial";
import { RestSheet } from "./rest-sheet";
import { spokenTime, timeLabel } from "./stopwatch";

/** The dial on its card, with what the time is for over it. */
export function RestWell({
  title,
  under,
  ...dial
}: ComponentProps<typeof RestDial> & {
  title: string;
  /** Under the ruler. */
  under?: ReactNode;
}) {
  const styles = useStyles();
  return (
    <View style={[styles.well, !under && styles.wellEnd]}>
      <Text style={styles.wellTitle}>{title}</Text>
      <RestDial {...dial} />
      {under}
    </View>
  );
}

/** Says whose time it is, and goes back to the default once the exercise has its own. */
export function DefaultLine({
  own,
  defaultSeconds,
  usual = false,
  onDefault,
}: {
  own: boolean;
  /** What it goes back to. */
  defaultSeconds: number;
  /** That's the rest you picked for this exercise in a workout, not the one for all of them. */
  usual?: boolean;
  onDefault: () => void;
}) {
  const styles = useStyles();
  if (!own)
    return (
      <View style={styles.under}>
        <Text role="small">
          {usual ? "Your rest for this exercise" : "Your default rest"}
        </Text>
      </View>
    );
  return (
    <Pressable
      haptic="tick"
      onPress={() => {
        onDefault();
        announce(
          `${usual ? "Your rest for this exercise" : "Default"}, ${defaultSeconds === 0 ? "off" : spokenTime(defaultSeconds)}`,
        );
      }}
      accessibilityRole="button"
      style={styles.under}
    >
      <Text style={styles.link}>
        Back to {usual ? "yours" : "default"}, {timeLabel(defaultSeconds)}
      </Text>
    </Pressable>
  );
}

/** A sheet with the dial, and maybe more under it. Tapping its number swaps the sheet for the number pad. */
export function DialSheet({
  visible,
  title,
  subtitle,
  seconds,
  padSeconds = seconds,
  onChange,
  onClose,
  about,
  min = 0,
  children,
  ...well
}: {
  visible: boolean;
  title: string;
  subtitle?: string;
  /** Over the number. */
  about: string;
  seconds: number;
  /** What the pad starts from, if not `seconds`. */
  padSeconds?: number;
  min?: number;
  onChange: (seconds: number) => void;
  onClose: () => void;
  under?: ReactNode;
  /** Under the dial's card. */
  children?: ReactNode;
}) {
  const styles = useStyles();
  const [typing, setTyping] = useState(false);
  if (typing && !visible) setTyping(false);
  const now = useRef(seconds);
  now.current = seconds;
  if (visible && typing)
    return (
      <RestSheet
        title={title}
        seconds={padSeconds}
        min={Math.max(1, min)}
        onDone={(s) => {
          onChange(s);
          setTyping(false);
        }}
        onClose={() => setTyping(false)}
      />
    );
  return (
    <MenuSheet visible={visible} onClose={onClose}>
      <View style={styles.title}>
        <Text role="title" accessibilityRole="header">
          {title}
        </Text>
        {subtitle !== undefined && <Text role="small">{subtitle}</Text>}
      </View>
      <RestWell
        {...well}
        min={min}
        title={about}
        seconds={seconds}
        now={now}
        onChange={(s) => {
          now.current = s;
          onChange(s);
        }}
        onType={() => setTyping(true)}
      />
      {children}
    </MenuSheet>
  );
}

/** The rest one exercise has of its own. Going back to the default closes the sheet. */
export function ExerciseRestSheet({
  visible,
  name,
  own,
  defaultSeconds,
  onChange,
  onClose,
}: {
  visible: boolean;
  name: string;
  /** Null: the default. */
  own: number | null;
  defaultSeconds: number;
  onChange: (seconds: number | null) => void;
  onClose: () => void;
}) {
  return (
    <DialSheet
      visible={visible}
      title={name}
      about="Rest after each set"
      seconds={own ?? defaultSeconds}
      // From Off, the pad starts at the default.
      padSeconds={own || defaultSeconds}
      onChange={onChange}
      onClose={onClose}
      under={
        <DefaultLine
          own={own !== null}
          defaultSeconds={defaultSeconds}
          onDefault={() => {
            onClose();
            onChange(null);
          }}
        />
      }
    />
  );
}

/**
 * Changes the rest that runs, from now. The dial stands still while the rest
 * goes on behind it. It's not in the strip, because the open deck and the
 * closed one each have a strip.
 */
export function RestNowSheet({
  open,
  timer,
  side,
  onChange,
  onClose,
}: {
  open: boolean;
  timer: RestTimer | null;
  side: SideName | null;
  onChange: (timer: RestTimer) => void;
  onClose: () => void;
}) {
  const resting = useRestTick(open ? timer : null, "down")?.phase === "resting";
  const [wasOpen, setWasOpen] = useState(false);
  const [openedFor, setOpenedFor] = useState(side);
  const [seconds, setSeconds] = useState(STEP);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open && timer) {
      setOpenedFor(side);
      const left = (timer.endsAt - Date.now()) / 1000;
      setSeconds(Math.max(1, Math.ceil(left / STEP)) * STEP);
    }
  }
  // The rest is up, or it's now the other side's, which isn't the one you opened this for.
  const visible = open && resting && openedFor === side;
  useEffect(() => {
    if (open && !visible) onClose();
  }, [open, visible, onClose]);
  return (
    <DialSheet
      visible={visible}
      title="Rest"
      about="From now"
      min={STEP}
      seconds={seconds}
      onChange={(s) => {
        setSeconds(s);
        onChange(pickedRest(timer, s));
      }}
      onClose={onClose}
    />
  );
}

const useStyles = themedStyles((c) => ({
  title: { gap: 2 },
  well: {
    borderRadius: 24,
    paddingHorizontal: 12,
    paddingTop: 10,
    backgroundColor: c.background,
  },
  wellEnd: { paddingBottom: 12 },
  wellTitle: { fontSize: 14, color: c.muted, textAlign: "center" },
  under: { minHeight: 48, alignItems: "center", justifyContent: "center" },
  link: { fontSize: 14, fontWeight: "600", textAlign: "center" },
}));
