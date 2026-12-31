// The app's rest dial, wherever you pick a rest.
import type { RestTimer, SideName } from "@lite/core";
import { type ReactNode, useEffect, useReducer, useRef, useState } from "react";
import { View } from "react-native";
import { PillButton } from "@/ui/pill-button";
import { Text, themedStyles } from "@/ui/theme";
import { RestDial } from "@/workout/rest-dial";
import { RestSheet } from "@/workout/rest-sheet";
import { DefaultLine } from "./default-line";
import { Pop } from "./pop";
import { MenuSheet } from "./sheet";

/** A sheet with the dial. Tapping its number swaps the sheet for the number pad. */
export function DialSheet({
  visible,
  title,
  about,
  well,
  seconds,
  min,
  onChange,
  onClose,
  under,
  children,
}: {
  visible: boolean;
  title: string;
  about?: string | undefined;
  /** Over the number. */
  well: string;
  seconds: number;
  min?: number;
  onChange: (seconds: number) => void;
  onClose: () => void;
  /** Under the ruler. */
  under?: ReactNode;
  children?: ReactNode;
}) {
  const styles = useStyles();
  const [typing, setTyping] = useState(false);
  const now = useRef(seconds);
  now.current = seconds;
  if (visible && typing)
    return (
      <RestSheet
        title={title}
        seconds={seconds}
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
        {about ? <Text role="small">{about}</Text> : null}
      </View>
      <View style={[styles.well, !under && styles.wellEnd]}>
        <Text style={styles.wellTitle}>{well}</Text>
        <RestDial
          seconds={seconds}
          now={now}
          {...(min !== undefined && { min })}
          onChange={(s) => {
            now.current = s;
            onChange(s);
          }}
          onType={() => setTyping(true)}
        />
        {under}
      </View>
      {children}
    </MenuSheet>
  );
}

/** One exercise's rest, which is the default one until you pick another. */
export function ExerciseRestSheet({
  own,
  defaultSeconds,
  onChange,
  ...sheet
}: Omit<
  Parameters<typeof DialSheet>[0],
  "seconds" | "well" | "under" | "onChange"
> & {
  own: number | null;
  defaultSeconds: number;
  onChange: (seconds: number | null) => void;
}) {
  return (
    <DialSheet
      {...sheet}
      well="Rest after each set"
      seconds={own ?? defaultSeconds}
      onChange={onChange}
      under={
        <DefaultLine
          own={own !== null}
          defaultSeconds={defaultSeconds}
          onDefault={() => onChange(null)}
        />
      }
    />
  );
}

export interface RestNowProps {
  open: boolean;
  timer: RestTimer | null;
  side: SideName | null;
  onChange: (timer: RestTimer) => void;
  onClose: () => void;
}

/** From now, as the app's presets do. The set was still logged when it was. */
const restFor = (timer: RestTimer, seconds: number): RestTimer => ({
  ...timer,
  endsAt: Date.now() + seconds * 1000,
  readyMs: seconds * 1000,
});

/** What's left. The menu closes when the rest is over. */
function useLeft({ open, timer, onClose }: RestNowProps): number {
  const [, tick] = useReducer((n: number) => n + 1, 0);
  const left = timer ? (timer.endsAt - Date.now()) / 1000 : 0;
  useEffect(() => {
    if (!open) return;
    const id = setInterval(tick, 250);
    return () => clearInterval(id);
  }, [open]);
  const over = open && left <= 0;
  useEffect(() => {
    if (over) onClose();
  }, [over, onClose]);
  return left;
}

/** The three rests of today's sheet, right over the time. */
export function RestCard(props: RestNowProps) {
  const styles = useStyles();
  const { open, timer, onChange, onClose } = props;
  const left = useLeft(props);
  return (
    <Pop visible={open && left > 0} onClose={onClose}>
      <Text role="small" style={styles.cardTitle} accessibilityRole="header">
        Rest from now
      </Text>
      <View style={styles.row}>
        {[60, 120, 180].map((s) => (
          <PillButton
            key={s}
            share
            label={`${s / 60}:00`}
            accessibilityLabel={`Rest ${s / 60} minute${s > 60 ? "s" : ""}`}
            haptic="tick"
            onPress={() => {
              onClose();
              if (timer) onChange(restFor(timer, s));
            }}
          />
        ))}
      </View>
    </Pop>
  );
}

/** Any time, on the dial the exercise menu has. It stands still while the rest runs on behind it. */
export function RestNowSheet(props: RestNowProps) {
  const { open, timer, onChange, onClose } = props;
  const left = useLeft(props);
  const [picked, setPicked] = useState<number | null>(null);
  const first = useRef(0);
  if (!open) first.current = 0;
  else if (first.current === 0)
    first.current = Math.max(15, Math.ceil(left / 15) * 15);
  if (!open && picked !== null) setPicked(null);
  return (
    <DialSheet
      visible={open && left > 0}
      title="Rest"
      well="From now"
      min={15}
      seconds={picked ?? first.current}
      onChange={(s) => {
        setPicked(s);
        if (timer) onChange(restFor(timer, s));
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
  cardTitle: { paddingHorizontal: 8, paddingTop: 2 },
  row: { flexDirection: "row", gap: 8 },
}));
