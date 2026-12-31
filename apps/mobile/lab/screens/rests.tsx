// A copy of src/app/settings/rests.tsx with other menus. Only for trying them out: change the app's own file for anything else.
import { resolveExercise, type Uuid } from "@lite/core";
import { Fragment, useState } from "react";
import { ScrollView } from "react-native";
import { useExerciseCatalog } from "@/exercises/use-exercise-catalog";
import { restLabel } from "@/history/logic";
import { Divider, Row, Section } from "@/settings/components";
import { ScreenTitle } from "@/ui/screen-title";
import { useListEnd } from "@/ui/tab-room";
import { Text, themedStyles } from "@/ui/theme";
import { useActiveWorkout } from "@/workout/active-workout";
import { ExerciseRestSheet } from "../menus/rest-menus";

/** The rests remembered per exercise, to change, or to remove by picking Default. */
export default function RestsScreen() {
  const styles = useStyles();
  const end = useListEnd(40);
  const catalog = useExerciseCatalog();
  const { restSettings, setExerciseRest } = useActiveWorkout();
  const { exercises, defaultSeconds } = restSettings;
  const [open, setOpen] = useState<Uuid | null>(null);
  const nameOf = (id: Uuid) =>
    resolveExercise(id, catalog.customById)?.name ?? "Unknown exercise";
  const rows = Object.entries(exercises)
    .map(([id, seconds]) => ({ id, seconds, name: nameOf(id) }))
    .sort((a, b) => a.name.localeCompare(b.name));
  return (
    <ScrollView
      style={styles.flex}
      contentContainerStyle={[styles.screen, end]}
    >
      <ScreenTitle title="Rest by exercise" />
      {catalog.ready && rows.length > 0 && (
        <Section
          title="Exercises"
          footer="A rest set in a routine comes first."
        >
          {rows.map((r, i) => (
            <Fragment key={r.id}>
              {i > 0 && <Divider />}
              <Row
                title={r.name}
                accessibilityLabel={`${r.name}, ${restLabel(r.seconds)}`}
                right={<Text style={styles.value}>{restLabel(r.seconds)}</Text>}
                chevron
                onPress={() => setOpen(r.id)}
              />
            </Fragment>
          ))}
        </Section>
      )}
      <ExerciseRestSheet
        visible={open !== null}
        title={open ? nameOf(open) : ""}
        own={open ? (exercises[open] ?? null) : null}
        defaultSeconds={defaultSeconds}
        onChange={(s) => {
          if (open) setExerciseRest(open, s);
          // The default one leaves the list, and the menu goes with it.
          if (s === null) setOpen(null);
        }}
        onClose={() => setOpen(null)}
      />
    </ScrollView>
  );
}

const useStyles = themedStyles((c) => ({
  flex: { flex: 1, backgroundColor: c.background },
  screen: { padding: 16 },
  value: { fontSize: 16, color: c.muted, fontVariant: ["tabular-nums"] },
}));
