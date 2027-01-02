// Your best lifts as pictures of you doing them, side by side.
import {
  formatWeight,
  type RecapLift,
  resolveExercise,
  type WeightUnit,
} from "@lite/core";
import { useRouter } from "expo-router";
import { Image, ScrollView, useWindowDimensions, View } from "react-native";
import { useGlWorks } from "@/stage/gl-support";
import { moveOf } from "@/stage/moves";
import { me } from "@/stage/people";
import { doingSet, figureSpec } from "@/stage/person-figure";
import { holdStills, usePicture } from "@/stage/stills";
import { useRoom } from "@/stage/use-room";
import { useLargeText } from "@/ui/large-text";
import { Pressable } from "@/ui/pressable";
import { Text, themedStyles } from "@/ui/theme";
import type { OwnData } from "./use-recaps";

export function LiftRow({
  title,
  lifts,
  customs,
  unit,
}: {
  title: string;
  lifts: readonly RecapLift[];
  customs: OwnData["customs"];
  unit: WeightUnit;
}) {
  const styles = useStyles();
  const { width } = useWindowDimensions();
  if (lifts.length === 0) return null;
  const wide = Math.min(190, width * 0.44);
  return (
    <View style={styles.block}>
      <Text role="heading" accessibilityRole="header" style={styles.title}>
        {title}
      </Text>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        onScroll={holdStills}
        scrollEventThrottle={16}
        contentContainerStyle={styles.row}
      >
        {lifts.map((l) => (
          <Lift
            key={l.exerciseId}
            lift={l}
            unit={unit}
            width={wide}
            customs={customs}
          />
        ))}
      </ScrollView>
    </View>
  );
}

function Lift({
  lift,
  unit,
  width,
  customs,
}: {
  lift: RecapLift;
  unit: WeightUnit;
  width: number;
  customs: OwnData["customs"];
}) {
  const styles = useStyles();
  const router = useRouter();
  const large = useLargeText();
  const has3d = useGlWorks();
  const item = resolveExercise(lift.exerciseId, customs);
  const { uri } = usePicture(
    item && `recap ${lift.exerciseId} ${lift.weightG} ${unit}`,
    useRoom(),
    () => {
      const person = me();
      const figure = doingSet(
        item as NonNullable<typeof item>,
        { id: lift.workoutId, weightG: lift.weightG },
        unit,
      );
      const { tall = 1.95, wide = 1.3 } = moveOf(figure.move);
      const size = Math.max(tall, wide) + 0.15;
      return {
        figures: [
          { id: person.id, person, at: [0, 0], ...figureSpec(figure, false) },
        ],
        camera: { at: [0, tall / 2, 0], height: size, width: size },
        floor: { radius: size / 2 - 0.05 },
      };
    },
    480,
  );
  const weight = formatWeight(lift.weightG, unit);
  return (
    <Pressable
      feedback="dim"
      style={{ width }}
      onPress={() =>
        router.push({
          pathname: "/exercises/[id]",
          params: { id: lift.exerciseId },
        })
      }
      accessibilityRole="button"
      accessibilityLabel={`${lift.exerciseName ?? "Unknown exercise"}, ${weight} for ${lift.reps}`}
      accessibilityHint="Shows your progress on it"
    >
      {has3d && item && (
        <View style={{ width, height: width }}>
          {uri && <Image source={{ uri }} style={{ width, height: width }} />}
        </View>
      )}
      <Text role="date" numberOfLines={1} adjustsFontSizeToFit>
        {weight}
      </Text>
      <Text numberOfLines={large ? undefined : 2} style={styles.name}>
        {lift.exerciseName ?? "Unknown exercise"}
      </Text>
      <Text role="small">
        {lift.reps} {lift.reps === 1 ? "rep" : "reps"}
      </Text>
    </Pressable>
  );
}

const useStyles = themedStyles(() => ({
  block: { gap: 4 },
  title: { paddingHorizontal: 16 },
  row: { paddingHorizontal: 16, gap: 12 },
  name: { fontWeight: "600" },
}));
