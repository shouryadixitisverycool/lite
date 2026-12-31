import { useState } from "react";
import { View } from "react-native";
import { Icon } from "@/ui/icon";
import { Pressable } from "@/ui/pressable";
import { Text, themedStyles } from "@/ui/theme";
import { NoteBox, notesLine } from "../../menus/notes";
import { WorkoutPage } from "../../menus/page";
import { DefaultLine, RestDial, RestPad } from "../../menus/rest";
import { MenuSheet, QuietButton, TitleLink } from "../../menus/sheet";
import { DEFAULT_REST, removeLift } from "../../menus/store";
import { MovePair } from "./move-pair";
import { useLift } from "./use-lift";

/** The rest is what you change mid-set, so it gets half the sheet. */
export default function ExerciseMenuA() {
  const styles = useStyles();
  const { lift, index, count, setRest, openDetails } = useLift();
  const [up, setUp] = useState<"menu" | "pad" | null>("menu");
  const [writing, setWriting] = useState(false);
  const close = () => {
    setUp(null);
    setWriting(false);
  };
  const line = lift ? notesLine(lift) : "";
  return (
    <WorkoutPage onMenu={() => {}} onLiftMenu={() => setUp("menu")}>
      {lift && (
        <MenuSheet visible={up === "menu"} onClose={close}>
          <TitleLink
            title={lift.name}
            about="Records, charts, muscles"
            hint="Opens the exercise"
            onPress={() => {
              close();
              openDetails();
            }}
          />
          <View style={styles.well}>
            <Text style={styles.wellTitle}>Rest after each set</Text>
            <RestDial
              compact
              seconds={lift.rest ?? DEFAULT_REST}
              onChange={setRest}
              onType={() => setUp("pad")}
            />
            <DefaultLine
              own={lift.rest !== null}
              defaultSeconds={DEFAULT_REST}
              onDefault={() => setRest(null)}
            />
          </View>
          {writing ? (
            <NoteBox lift={lift} autoFocus />
          ) : (
            <Pressable
              haptic="tap"
              onPress={() => setWriting(true)}
              accessibilityRole="button"
              accessibilityLabel={line ? `Note, ${line}` : "Add a note"}
              style={styles.note}
            >
              {!line && <Icon name="add" size="small" />}
              <Text
                style={line ? styles.noteText : styles.strong}
                numberOfLines={2}
              >
                {line || "Note"}
              </Text>
            </Pressable>
          )}
          <View style={styles.foot}>
            <MovePair lift={lift} index={index} count={count} />
            <QuietButton
              label="Remove"
              spoken={`Remove ${lift.name}`}
              onPress={() => {
                close();
                void removeLift(lift);
              }}
            />
          </View>
        </MenuSheet>
      )}
      {lift && up === "pad" && (
        <RestPad
          title={lift.name}
          seconds={lift.rest ?? DEFAULT_REST}
          onDone={(s) => {
            setRest(s);
            setUp("menu");
          }}
          onClose={() => setUp("menu")}
        />
      )}
    </WorkoutPage>
  );
}

const useStyles = themedStyles((c) => ({
  strong: { fontWeight: "600" },
  well: {
    borderRadius: 24,
    paddingHorizontal: 12,
    paddingTop: 10,
    backgroundColor: c.background,
  },
  wellTitle: { fontSize: 14, color: c.muted, textAlign: "center" },
  note: {
    minHeight: 56,
    borderRadius: 24,
    paddingHorizontal: 18,
    paddingVertical: 12,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    backgroundColor: c.background,
  },
  noteText: { flex: 1 },
  foot: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
}));
