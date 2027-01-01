import type { FriendOverview } from "@lite/core";
import { useRouter } from "expo-router";
import { useState } from "react";
import { ScrollView } from "react-native";
import { currentMonth, groupTitle, periodName } from "@/recap/logic";
import { BottomSheet, SheetScroll } from "@/ui/bottom-sheet";
import { Pressable } from "@/ui/pressable";
import { Text, themedStyles } from "@/ui/theme";
import { dayLetters } from "./logic";
import { WeekStrip } from "./week-strip";

/** Where Friends leads: everyone's week, the leaderboards and what you all did this month. */
export function Places({
  friends,
  dayBoundariesMs,
  nowMs,
  onProfile,
}: {
  friends: readonly FriendOverview[];
  dayBoundariesMs: readonly number[];
  /** Server time. */
  nowMs: number;
  onProfile: (id: string) => void;
}) {
  const styles = useStyles();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const month = currentMonth(nowMs);
  return (
    <>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        style={styles.places}
        contentContainerStyle={styles.row}
      >
        <Place
          label="Everyone"
          hint="Shows who trained this week"
          onPress={() => setOpen(true)}
        />
        <Place
          label="Leaderboards"
          hint="Ranks you and your friends"
          onPress={() => router.push("/leaderboards")}
        />
        <Place
          label={periodName(month, nowMs)}
          spoken={groupTitle(month, nowMs)}
          hint="Shows what you and your friends did"
          onPress={() =>
            router.push({
              pathname: "/recap/group",
              params: { year: month.year, month: month.month },
            })
          }
        />
      </ScrollView>
      <BottomSheet
        visible={open}
        style={styles.sheet}
        onClose={() => setOpen(false)}
      >
        <Text role="title" accessibilityRole="header">
          Everyone
        </Text>
        <SheetScroll>
          <WeekStrip
            letters={dayLetters(dayBoundariesMs)}
            friends={friends}
            onPress={(id) => {
              setOpen(false);
              onProfile(id);
            }}
          />
        </SheetScroll>
      </BottomSheet>
    </>
  );
}

function Place({
  label,
  spoken = label,
  hint,
  onPress,
}: {
  label: string;
  spoken?: string;
  hint: string;
  onPress: () => void;
}) {
  const styles = useStyles();
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={spoken}
      accessibilityHint={hint}
      hitSlop={{ top: 6, bottom: 6 }}
      style={styles.place}
    >
      <Text style={styles.label}>{label}</Text>
    </Pressable>
  );
}

const useStyles = themedStyles((c) => ({
  places: { flexGrow: 0 },
  row: { paddingHorizontal: 16, paddingVertical: 6, gap: 8 },
  place: {
    minHeight: 36,
    justifyContent: "center",
    paddingHorizontal: 14,
    borderRadius: 18,
    backgroundColor: c.secondary,
  },
  label: { fontSize: 14, fontWeight: "600" },
  sheet: { gap: 12 },
}));
