import type { ReactNode } from "react";
import { StyleSheet, View } from "react-native";
import { useRoom } from "@/ui/kit";

/** The panel. Same colour as the ground, so it's one surface. */
export function Floor({
  children,
  bottom = 28,
}: {
  children?: ReactNode | undefined;
  bottom?: number;
}) {
  const room = useRoom();
  return (
    <View
      style={[
        styles.floor,
        { backgroundColor: room.floor, paddingBottom: bottom },
      ]}
    >
      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  floor: { flexGrow: 1, paddingHorizontal: 18, paddingTop: 18, gap: 14 },
});
