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
import { ExerciseRestSheet } from "@/workout/rest-menu";

/** The rests remembered per exercise, to change, or to put back to the default. */
export default function RestsScreen() {
  const styles = useStyles();
  const end = useListEnd(40);
  const catalog = useExerciseCatalog();
  const { restSettings, setExerciseRest } = useActiveWorkout();
  const { exercises, defaultSeconds } = restSettings;
  // The name stays while the sheet slides away.
  const [id, setId] = useState<Uuid | null>(null);
  const [open, setOpen] = useState(false);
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
                onPress={() => {
                  setId(r.id);
                  setOpen(true);
                }}
              />
            </Fragment>
          ))}
        </Section>
      )}
      <ExerciseRestSheet
        visible={open}
        name={id ? nameOf(id) : ""}
        own={id ? (exercises[id] ?? null) : null}
        defaultSeconds={defaultSeconds}
        onChange={(s) => id && setExerciseRest(id, s)}
        onClose={() => setOpen(false)}
      />
    </ScrollView>
  );
}

const useStyles = themedStyles((c) => ({
  flex: { flex: 1, backgroundColor: c.background },
  screen: { padding: 16 },
  value: { fontSize: 16, color: c.muted, fontVariant: ["tabular-nums"] },
}));
