import { useState } from "react";
import { View } from "react-native";
import { Icon } from "@/ui/icon";
import { Pressable } from "@/ui/pressable";
import { Text, themedStyles } from "@/ui/theme";
import { NoteBox, notesLine } from "../../menus/notes";
import { WorkoutPage } from "../../menus/page";
import { DefaultLine, RestDial, RestPad, restText } from "../../menus/rest";
import { Popover, PopoverLine, useSpot } from "../../menus/sheet";
import { DEFAULT_REST, type Lift, removeLift } from "../../menus/store";
import { MovePair } from "./move-pair";
import { useLift } from "./use-lift";

/** What you use mid-set is on the page, and opens where it is. The menu keeps the leftovers. */
export default function ExerciseMenuC() {
  const styles = useStyles();
  const { lift, index, count, setRest, openDetails } = useLift();
  const menu = useSpot();
  const [open, setOpen] = useState<"rest" | "note" | null>("rest");
  const [typing, setTyping] = useState(false);
  const flip = (kind: "rest" | "note") =>
    setOpen((now) => (now === kind ? null : kind));

  const underName = (l: Lift) => {
    const line = notesLine(l);
    return (
      <View style={styles.under}>
        <View style={styles.pills}>
          <Pill
            label="Rest"
            value={restText(l.rest ?? DEFAULT_REST)}
            open={open === "rest"}
            onPress={() => flip("rest")}
          />
          <Pill
            label={line || "Note"}
            icon={!line}
            open={open === "note"}
            onPress={() => flip("note")}
          />
        </View>
        {open === "rest" && (
          <View style={styles.card}>
            <RestDial
              small
              seconds={l.rest ?? DEFAULT_REST}
              onChange={setRest}
              onType={() => setTyping(true)}
            />
            <DefaultLine
              own={l.rest !== null}
              defaultSeconds={DEFAULT_REST}
              onDefault={() => setRest(null)}
            />
          </View>
        )}
        {open === "note" && <NoteBox lift={l} />}
      </View>
    );
  };

  return (
    <WorkoutPage
      onMenu={() => {}}
      onLiftMenu={menu.open}
      liftMenuRef={menu.button}
      underName={underName}
    >
      {lift && (
        <Popover spot={menu.spot} onClose={menu.close}>
          <PopoverLine
            label="Records and charts"
            onPress={() => {
              menu.close();
              openDetails();
            }}
          />
          <View style={styles.move}>
            <MovePair lift={lift} index={index} count={count} />
          </View>
          <PopoverLine
            label="Remove"
            quiet
            onPress={() => {
              menu.close();
              void removeLift(lift);
            }}
          />
        </Popover>
      )}
      {lift && typing && (
        <RestPad
          title={lift.name}
          seconds={lift.rest ?? DEFAULT_REST}
          onDone={(s) => {
            setRest(s);
            setTyping(false);
          }}
          onClose={() => setTyping(false)}
        />
      )}
    </WorkoutPage>
  );
}

function Pill(props: {
  label: string;
  value?: string;
  icon?: boolean;
  open: boolean;
  onPress: () => void;
}) {
  const styles = useStyles();
  const { label, value, open } = props;
  return (
    <Pressable
      haptic="tick"
      onPress={props.onPress}
      accessibilityRole="button"
      accessibilityLabel={value ? `${label} ${value}` : label}
      accessibilityState={{ expanded: open }}
      style={[styles.pill, open && styles.pillOn]}
    >
      {props.icon && (
        <Icon name="add" size="small" color={open ? "onPrimary" : "text"} />
      )}
      <Text numberOfLines={1} style={[styles.pillText, open && styles.onText]}>
        {label}
      </Text>
      {value && (
        <Text style={[styles.pillValue, open && styles.onText]}>{value}</Text>
      )}
    </Pressable>
  );
}

const useStyles = themedStyles((c) => ({
  under: { paddingHorizontal: 16, paddingVertical: 8, gap: 12 },
  pills: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  pill: {
    minHeight: 48,
    maxWidth: "100%",
    borderRadius: 24,
    paddingHorizontal: 18,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    backgroundColor: c.secondary,
  },
  pillOn: { backgroundColor: c.primary },
  pillText: { flexShrink: 1, fontSize: 14, fontWeight: "600" },
  pillValue: { fontSize: 20, fontWeight: "600" },
  onText: { color: c.onPrimary },
  card: {
    borderRadius: 24,
    paddingHorizontal: 12,
    paddingTop: 12,
    backgroundColor: c.surface,
  },
  move: { paddingHorizontal: 12, paddingVertical: 4, alignItems: "flex-start" },
}));
