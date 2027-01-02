import { type ComponentProps, useState } from "react";
import { type LayoutChangeEvent, View } from "react-native";
import { ConnectionStatus, Unseen } from "@/sync/connection-status";
import type { Said } from "@/sync/use-connection";
import { useLargeText } from "@/ui/large-text";
import { themedStyles } from "@/ui/theme";
import { HeaderStatus } from "./header-status";

/** Between the sets and the connection. */
const GAP = 8;

/**
 * The line with the time and the sets, and the connection after them. It's one line high,
 * whatever shows, so the sets under it never move. The whole sentence has the line to itself
 * for its first seconds. Where two words don't fit, the count of sets gives way, and then the time.
 */
export function WorkoutStatus({
  said,
  onConnection,
  ...times
}: ComponentProps<typeof HeaderStatus> & {
  said: Said | null;
  onConnection: () => void;
}) {
  const styles = useStyles();
  const large = useLargeText();
  const [room, setRoom] = useState(0);
  const [widths, setWidths] = useState({ all: 0, time: 0, words: 0, title: 0 });
  const measure = (part: keyof typeof widths) => (e: LayoutChangeEvent) => {
    const { width } = e.nativeEvent.layout;
    setWidths((w) => (w[part] === width ? w : { ...w, [part]: width }));
  };
  const text = said?.text;
  const whole = said?.fresh === true && !large && widths.title <= room;
  const words = !text
    ? null
    : whole
      ? text.title
      : said?.words
        ? text.short
        : null;
  const fits = (beside: number) => beside + GAP + widths.words <= room;
  const keep = !text
    ? "all"
    : whole
      ? "none"
      : fits(widths.all)
        ? "all"
        : fits(widths.time)
          ? "time"
          : "none";
  const status = (shown: string | null) =>
    text && (
      <ConnectionStatus text={text} words={shown} onPress={onConnection} />
    );
  return (
    <View onLayout={(e) => setRoom(e.nativeEvent.layout.width)}>
      {text && (
        <Unseen>
          <View style={styles.own} onLayout={measure("all")}>
            <HeaderStatus {...times} />
          </View>
          <View style={styles.own} onLayout={measure("time")}>
            <HeaderStatus {...times} brief />
          </View>
          <View style={styles.own} onLayout={measure("words")}>
            {status(said?.words ? text.short : null)}
          </View>
          <View style={styles.own} onLayout={measure("title")}>
            {status(text.title)}
          </View>
        </Unseen>
      )}
      <View style={styles.line}>
        {keep !== "none" && <HeaderStatus {...times} brief={keep === "time"} />}
        {status(words)}
      </View>
    </View>
  );
}

const useStyles = themedStyles(() => ({
  own: { alignSelf: "flex-start" },
  line: { flexDirection: "row", alignItems: "center", gap: GAP },
}));
