import { type ComponentProps, useState } from "react";
import { type LayoutChangeEvent, View } from "react-native";
import { plural } from "@/settings/logic";
import { type Safe, useConnectionStatus } from "@/sync/connection-sheet";
import { ConnectionStatus, Unseen } from "@/sync/connection-status";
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
  const [room, setRoom] = useState(0);
  const [widths, setWidths] = useState({
    all: 0,
    time: 0,
    short: 0,
    icon: 0,
    title: 0,
  });
  /** The sentence that `widths.title` is for. */
  const [measured, setMeasured] = useState("");
  const measure = (part: keyof typeof widths) => (e: LayoutChangeEvent) => {
    const { width } = e.nativeEvent.layout;
    setWidths((w) => (w[part] === width ? w : { ...w, [part]: width }));
  };
  const text = said?.text;
  const whole =
    said?.fresh === true &&
    !large &&
    measured === said.text.title &&
    widths.title <= room;
  const words = !text
    ? null
    : whole
      ? text.title
      : said?.words
        ? text.short
        : null;
  const need = words ? widths.short : widths.icon;
  const fits = (beside: number) => beside + GAP + need <= room;
  // Until it's measured, which takes a frame, nothing else changes.
  const ready = need > 0;
  const keep =
    !text || !ready
      ? "all"
      : whole
        ? "none"
        : fits(widths.all)
          ? "all"
          : fits(widths.time)
            ? "time"
            : "none";
  const status = (shown: string | null) =>
    text && <ConnectionStatus text={text} words={shown} onPress={open} />;
  return (
    <View onLayout={(e) => setRoom(e.nativeEvent.layout.width)}>
      {text && (
        <Unseen>
          <View style={styles.own} onLayout={measure("time")}>
            <HeaderStatus {...times} brief />
          </View>
          <View style={styles.own} onLayout={measure("short")}>
            {status(text.short)}
          </View>
          <View style={styles.own} onLayout={measure("icon")}>
            {status(null)}
          </View>
          <View
            style={styles.own}
            key={text.title}
            onLayout={(e) => {
              measure("title")(e);
              setMeasured(text.title);
            }}
          >
            {status(text.title)}
          </View>
        </Unseen>
      )}
      {text && (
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
      <View style={[styles.line, text && styles.over]}>
        {keep !== "none" && <HeaderStatus {...times} brief={keep === "time"} />}
        {text && (
          <View style={ready ? styles.said : styles.unready}>
            {status(words)}
          </View>
        )}
      </View>
      {sheet}
    </View>
  );
}

const useStyles = themedStyles(() => ({
  own: { alignSelf: "flex-start" },
  line: { flexDirection: "row", alignItems: "center", gap: GAP },
  said: { flexShrink: 1, minWidth: 0 },
  unready: { position: "absolute", opacity: 0 },
  size: { opacity: 0 },
  over: { position: "absolute", top: 0, bottom: 0, left: 0, right: 0 },
}));
