import { useState } from "react";
import { View } from "react-native";
import { Haptic } from "@/ui/haptic";
import { useLargeText } from "@/ui/large-text";
import { Pressable } from "@/ui/pressable";
import { Segmented } from "@/ui/segmented";
import { Text, themedStyles } from "@/ui/theme";
import { NoteBox } from "../../menus/notes";
import { WorkoutPage } from "../../menus/page";
import { LiftList } from "../../menus/reorder";
import { RestPad, restText } from "../../menus/rest";
import { MenuSheet, QuietButton, TitleLink } from "../../menus/sheet";
import { DEFAULT_REST, removeLift, workout } from "../../menus/store";
import { useLift } from "./use-lift";

type Pane = "rest" | "note" | "order";
const TIMES = [30, 60, 90, 120, 150, 180, 240, 300];

/** Three rooms. The picker sits under the thumb and shows what each one is set to. */
export default function ExerciseMenuB() {
  const styles = useStyles();
  const large = useLargeText();
  const { lifts } = workout.use();
  const { lift, index, count, setRest, openDetails } = useLift();
  const [up, setUp] = useState<"menu" | "pad" | null>("menu");
  const [pane, setPane] = useState<Pane>("rest");
  const rest = lift?.rest ?? DEFAULT_REST;
  const close = () => setUp(null);
  if (!lift) return <WorkoutPage onMenu={() => {}} onLiftMenu={() => {}} />;

  const tile = (
    key: string,
    label: string,
    on: boolean,
    onPress: () => void,
    under?: string,
  ) => (
    <Pressable
      key={key}
      haptic="tick"
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={under ? `${label}, ${under}` : label}
      accessibilityState={{ selected: on }}
      style={[styles.tile, large && styles.tileLarge, on && styles.tileOn]}
    >
      <Text role="date" maxFontSizeMultiplier={1.5} style={on && styles.onText}>
        {label}
      </Text>
      {under && (
        <Text role="minimum" style={on && styles.onText}>
          {under}
        </Text>
      )}
    </Pressable>
  );

  return (
    <WorkoutPage onMenu={() => {}} onLiftMenu={() => setUp("menu")}>
      <MenuSheet
        visible={up === "menu"}
        onClose={close}
        footer={
          <View style={styles.picker}>
            <Segmented
              label="What to change"
              value={pane}
              onChange={setPane}
              options={[
                { value: "rest", label: `Rest ${restText(rest)}` },
                {
                  value: "note",
                  label: "Note",
                  ...((lift.always || lift.today) && {
                    icon: "check" as const,
                  }),
                },
                { value: "order", label: `${index + 1} of ${count}` },
              ]}
            />
          </View>
        }
      >
        <TitleLink
          title={lift.name}
          about="Records, charts, muscles"
          hint="Opens the exercise"
          onPress={() => {
            close();
            openDetails();
          }}
        />
        <View style={styles.room}>
          {pane === "rest" && (
            <View style={styles.tiles}>
              {tile(
                "default",
                restText(DEFAULT_REST),
                lift.rest === null,
                () => setRest(null),
                "Default",
              )}
              {tile("off", "Off", lift.rest === 0, () => setRest(0))}
              {TIMES.map((t) =>
                tile(String(t), restText(t), lift.rest === t, () => setRest(t)),
              )}
              {lift.rest !== null && lift.rest > 0 && !TIMES.includes(lift.rest)
                ? tile("own", restText(lift.rest), true, () => setUp("pad"))
                : null}
              {tile("other", "Other", false, () => setUp("pad"))}
            </View>
          )}
          {pane === "note" && <NoteBox lift={lift} />}
          {pane === "order" && (
            <>
              <LiftList
                lifts={lifts}
                render={(l) => (
                  <Text
                    numberOfLines={2}
                    style={l.id === lift.id ? styles.here : styles.other}
                  >
                    {l.name}
                  </Text>
                )}
              />
              <View style={styles.remove}>
                <QuietButton
                  label={`Remove ${lift.name}`}
                  onPress={() => {
                    close();
                    void removeLift(lift);
                  }}
                />
              </View>
            </>
          )}
        </View>
      </MenuSheet>
      {up === "pad" && (
        <RestPad
          title={lift.name}
          seconds={rest}
          onDone={(s) => {
            Haptic.confirm();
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
  // About as tall as the longest pane, so the picker keeps still under the thumb.
  room: { minHeight: 344 },
  picker: { paddingTop: 16 },
  tiles: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  tile: {
    flexGrow: 1,
    flexBasis: "30%",
    minHeight: 72,
    borderRadius: 20,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: c.background,
  },
  tileLarge: { flexBasis: "45%" },
  tileOn: { backgroundColor: c.primary },
  onText: { color: c.onPrimary },
  here: { fontSize: 20, fontWeight: "600" },
  other: { color: c.muted },
  remove: { alignItems: "center" },
}));
