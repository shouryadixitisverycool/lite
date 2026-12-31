import { View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { weekStrip } from "@/history/logic";
import { WeekStrip } from "@/home/week-strip";
import { Text, useColors } from "@/ui/theme";
import { useSwitch } from "../../state";
import { useHome } from "./use-home";

export default function SampleA() {
  const { top } = useSafeAreaInsets();
  const c = useColors();
  const warm = useSwitch("tone") === "warm";
  const { data, nowMs } = useHome();
  if (!data) return null;
  const streak = data.streak.currentStreakWeeks;
  return (
    <View
      style={{
        flex: 1,
        gap: 12,
        padding: 16,
        paddingTop: 16 + top,
        backgroundColor: c.background,
      }}
    >
      <Text role="title">{warm ? "Good to see you" : "This week"}</Text>
      <WeekStrip days={weekStrip(data.trainedDays, nowMs)} rows={[]} />
      {streak > 1 && <Text>{streak} weeks in a row</Text>}
    </View>
  );
}
