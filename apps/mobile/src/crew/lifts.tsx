// The lifts of one workout: a body per lift, then its sets as plain numbers.
import {
  type OpenString,
  resolveExercise,
  type SetType,
  type Uuid,
  type WeightUnit,
} from "@lite/core";
import { StyleSheet, View } from "react-native";
import { setValueLabel } from "@/friends/logic";
import { groupSupersets, noteText, rpeLabel } from "@/friends/stats";
import { prPillLabel } from "@/history/logic";
import { HEAT, type Person } from "@/stage/people";
import { Icon } from "@/ui/icon";
import { Press, T, useRoom } from "@/ui/kit";
import { setLabels } from "@/workout/logic";
import { useCrew } from "./crew-store";
import { COLD, heatForExercise } from "./heat";
import { Head } from "./mini";
import { BodyRow } from "./rows";

export interface LiftSet {
  id: Uuid;
  type: OpenString<SetType>;
  weightG: number | null;
  reps: number | null;
  durationS: number | null;
  distanceM: number | null;
  rpe: number | null;
  prKinds: readonly string[];
  /** Who reacted, by id. */
  by: readonly Uuid[];
}
export interface Lift {
  id: Uuid;
  exerciseId: Uuid;
  name: string;
  notes: string | null;
  supersetGroup: number | null;
  sets: readonly LiftSet[];
}

export function Lifts({
  person,
  lifts,
  unit,
  onLift,
  onFive,
  selfId,
  focus,
  nameOf,
}: {
  person: Person;
  lifts: readonly Lift[];
  unit: WeightUnit;
  onLift: (exerciseId: Uuid) => void;
  /** Gives or takes back a high five on a record. Only for someone else's. */
  onFive?: ((set: LiftSet, on: boolean) => void) | undefined;
  selfId: Uuid;
  /** Lifts that work this muscle stay lit; the rest step back. */
  focus?: string | null | undefined;
  nameOf: (id: Uuid) => string;
}) {
  const room = useRoom();
  return groupSupersets(lifts, (l) => l.supersetGroup).map((g) => (
    <View
      key={g.items[0]?.id}
      style={
        g.supersetGroup !== null && [
          styles.super,
          { borderLeftColor: room.ink },
        ]
      }
      {...(g.supersetGroup !== null && { accessibilityLabel: "Superset" })}
    >
      {g.items.map((l) => {
        const x = resolveExercise(l.exerciseId);
        const off = focus
          ? !(
              x?.primaryMuscles.includes(focus as never) ||
              x?.secondaryMuscles.includes(focus as never)
            )
          : false;
        const labels = setLabels(l.sets.map((s) => s.type));
        const note = noteText(l.notes);
        return (
          <View key={l.id} style={{ opacity: off ? 0.35 : 1 }}>
            <BodyRow
              person={person}
              heat={x ? heatForExercise(x) : COLD}
              crop
              size={60}
              title={l.name.replace(/ - .*$/, "")}
              sub={note}
              label={`${l.name}${note ? `. ${note}` : ""}`}
              hint="Opens the lift"
              onPress={() => onLift(l.exerciseId)}
            />
            <View style={styles.sets}>
              {l.sets.map((s, i) => {
                const value = setValueLabel(s, unit) || "✓";
                const pr = s.prKinds.length > 0;
                const mine = s.by.includes(selfId);
                const spoken = `Set ${labels[i]}, ${value}${rpeLabel(s.rpe) ? `, ${rpeLabel(s.rpe)}` : ""}${pr ? `, record: ${s.prKinds.map(prPillLabel).join(", ")}` : ""}${s.by.length > 0 ? `, high fives from ${s.by.map(nameOf).join(", ")}` : ""}`;
                const face = (
                  <>
                    {!labels[i]?.match(/^\d+$/) && (
                      <T as="small" tone={pr ? "onHeat" : "soft"}>
                        {labels[i]}
                      </T>
                    )}
                    <T
                      as="num"
                      tone={pr ? "onHeat" : "ink"}
                      style={{ fontSize: 17 }}
                    >
                      {value}
                    </T>
                    {rpeLabel(s.rpe) && (
                      <T
                        as="small"
                        tone={pr ? "onHeat" : "soft"}
                      >{`@${rpeLabel(s.rpe)?.replace("RPE ", "")}`}</T>
                    )}
                    {pr && (
                      <Icon name="peak" size={18} color="#2B0B00" weight={3} />
                    )}
                    {s.by.map((id) => (
                      <ByHead key={id} id={id} />
                    ))}
                    {pr && onFive && !mine && (
                      <Icon name="five" size={24} color="#2B0B00" />
                    )}
                  </>
                );
                const look = [
                  styles.set,
                  { backgroundColor: pr ? HEAT : room.pad },
                ];
                return pr && onFive ? (
                  <Press
                    key={s.id}
                    label={spoken}
                    hint={
                      mine ? "Takes your high five back" : "Gives a high five"
                    }
                    selected={mine}
                    haptic={null}
                    onPress={() => onFive(s, !mine)}
                    style={[...look, { minHeight: 48 }]}
                  >
                    {face}
                  </Press>
                ) : (
                  <View
                    key={s.id}
                    style={look}
                    accessible
                    accessibilityLabel={spoken}
                  >
                    {face}
                  </View>
                );
              })}
            </View>
          </View>
        );
      })}
    </View>
  ));
}

function ByHead({ id }: { id: Uuid }) {
  const crew = useCrew();
  return (
    <View style={styles.by}>
      <Head person={crew.personOf(id)} size={20} />
    </View>
  );
}

const styles = StyleSheet.create({
  super: { borderLeftWidth: 4, borderRadius: 4, paddingLeft: 12 },
  sets: { flexDirection: "row", flexWrap: "wrap", gap: 7, marginBottom: 12 },
  set: {
    flexDirection: "row",
    alignItems: "center",
    gap: 7,
    borderRadius: 20,
    minHeight: 40,
    paddingHorizontal: 14,
  },
  by: { backgroundColor: "#FFFFFFCC", borderRadius: 13, padding: 3 },
});
