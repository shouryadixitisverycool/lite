import { View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { weekStrip } from "@/history/logic";
import { Text, useColors } from "@/ui/theme";
import { useSwitch } from "../../state";
import { useHome } from "./use-home";

export default function SampleB() {
  const { top } = useSafeAreaInsets();
  const c = useColors();
  const warm = useSwitch("tone") === "warm";
  const { data, nowMs } = useHome();
  if (!data) return null;
  const days = weekStrip(data.trainedDays, nowMs);
  return (
    <View
      style={{
        flex: 1,
        padding: 16,
        paddingTop: 16 + top,
        backgroundColor: c.background,
      }}
    >
      <Text style={{ fontSize: 72 }}>
        {days.filter((d) => d.trained).length}
      </Text>
      <Text>{warm ? "days trained, nice" : "days trained this week"}</Text>
    </View>
  );
}
