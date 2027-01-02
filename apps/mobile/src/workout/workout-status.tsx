import { type ComponentProps, useState } from "react";
import { type LayoutChangeEvent, View } from "react-native";
import { plural } from "@/settings/logic";
import { type Safe, useConnectionStatus } from "@/sync/connection-sheet";
import { ConnectionStatus, Unseen } from "@/sync/connection-status";
import type { ConnectionText } from "@/sync/connection-text";
import type { Said } from "@/sync/use-connection";
import { useLargeText } from "@/ui/large-text";
import { themedStyles } from "@/ui/theme";
import { HeaderStatus } from "./header-status";

const workoutSafe: Safe = (_, { waiting }) =>
  `This workout is saved on this phone.${waiting > 0 ? ` ${plural(waiting, "change")} ${waiting === 1 ? "hasn't" : "haven't"} reached your server yet.` : ""}`;

/** Between the sets and the connection. */
const GAP = 8;

/**
 * The line with the time and the sets, and the connection after them. It's one line high,
 * whatever shows, so the sets under it never move. The whole sentence has the line to itself
 * for its first seconds. Where two words don't fit, the count of sets gives way, and then the time.
 * The time and the sets alone decide its size, so it can't push the buttons beside it to another line.
 */
export function WorkoutStatus(times: ComponentProps<typeof HeaderStatus>) {
  const styles = useStyles();
  const large = useLargeText();
  const { said, open, sheet } = useConnectionStatus(workoutSafe);
  // Measuring takes a frame. Until then the last words stay, and before any nothing changes.
  const [drawn, setDrawn] = useState<Said | null>(null);
  if (!said && drawn) setDrawn(null);
  else if (
    said &&
    drawn?.state.id === said.state.id &&
    (drawn.state !== said.state || drawn.fresh !== said.fresh)
  )
    setDrawn(said);
  const [room, setRoom] = useState(0);
  const [widths, setWidths] = useState({
    all: 0,
    time: 0,
    short: 0,
    icon: 0,
    title: 0,
  });
  const measure = (part: keyof typeof widths) => (e: LayoutChangeEvent) => {
    const { width } = e.nativeEvent.layout;
    setWidths((w) => (w[part] === width ? w : { ...w, [part]: width }));
  };
  const text = said && room > 0 && widths.all > 0 ? drawn?.text : undefined;
  const whole = drawn?.fresh === true && !large && widths.title <= room;
  const words = !text
    ? null
    : whole
      ? text.title
      : drawn?.words
        ? text.short
        : null;
  const need = words ? widths.short : widths.icon;
  const fits = (beside: number) => beside + GAP + need <= room;
  const keep = !text
    ? "all"
    : whole
      ? "none"
      : fits(widths.all)
        ? "all"
        : fits(widths.time)
          ? "time"
          : "none";
  const status = (of: ConnectionText, shown: string | null) => (
    <ConnectionStatus text={of} words={shown} onPress={open} />
  );
  return (
    <View onLayout={(e) => setRoom(e.nativeEvent.layout.width)}>
      {said && (
        // Another reason has other widths, so it's measured from the start.
        <Unseen key={said.state.id}>
          <View style={styles.own} onLayout={measure("time")}>
            <HeaderStatus {...times} brief />
          </View>
          <View style={styles.own} onLayout={measure("short")}>
            {status(said.text, said.text.short)}
          </View>
          <View style={styles.own} onLayout={measure("icon")}>
            {status(said.text, null)}
          </View>
          <View
            style={styles.own}
            onLayout={(e) => {
              measure("title")(e);
              setDrawn(said);
            }}
          >
            {status(said.text, said.text.title)}
          </View>
        </Unseen>
      )}
      {said && (
        <View
          style={[styles.own, styles.size]}
          onLayout={measure("all")}
          pointerEvents="none"
          aria-hidden
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
        >
          <HeaderStatus {...times} />
        </View>
      )}
      <View style={[styles.line, said && styles.over]}>
        {keep !== "none" && <HeaderStatus {...times} brief={keep === "time"} />}
        {text && <View style={styles.said}>{status(text, words)}</View>}
      </View>
      {sheet}
    </View>
  );
}

const useStyles = themedStyles(() => ({
  own: { alignSelf: "flex-start" },
  line: { flexDirection: "row", alignItems: "center", gap: GAP },
  said: { flexShrink: 1, minWidth: 0 },
  size: { opacity: 0 },
  over: { position: "absolute", top: 0, bottom: 0, left: 0, right: 0 },
}));
