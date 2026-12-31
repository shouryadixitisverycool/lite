import { useLocalSearchParams, useRouter } from "expo-router";
import { ScrollView, View } from "react-native";
import { Plate } from "@/achievements/components";
import {
  amountSoFar,
  nameOf,
  plateOf,
  progressText,
  tierDetail,
  tierTitle,
  toGo,
  topTier,
} from "@/achievements/logic";
import { useAchievements } from "@/achievements/use-achievements";
import { useAppStore } from "@/data/app-store";
import { shortDateLabel } from "@/history/logic";
import { FailedRead, MessagePage } from "@/ui/message-page";
import { Pressable } from "@/ui/pressable";
import { ScreenTitle } from "@/ui/screen-title";
import { useListEnd } from "@/ui/tab-room";
import { Text, themedStyles } from "@/ui/theme";

/** One achievement: how far along it is, and every step with the day it was reached. A reached step opens its workout. */
export default function AchievementScreen() {
  const styles = useStyles();
  const end = useListEnd(32);
  const router = useRouter();
  const { weightUnit } = useAppStore();
  const { id, userId } = useLocalSearchParams<{
    id: string;
    userId?: string;
  }>();
  const { data, failure, nowMs } = useAchievements(userId);
  const a = data?.list.find((x) => x.id === id);
  const header = <ScreenTitle title={a ? nameOf(a) : "Achievement"} />;
  if (data === undefined)
    return failure ? (
      <>
        {header}
        <FailedRead {...failure} />
      </>
    ) : (
      header
    );
  if (data === null)
    return (
      <>
        {header}
        <MessagePage
          title="You're no longer friends"
          button="Back to friends"
          onPress={() => router.dismissTo("/friends")}
        />
      </>
    );
  if (data.synced && !a)
    return (
      <>
        {header}
        <MessagePage
          title="Nothing to show here"
          button="Back to achievements"
          onPress={() =>
            router.dismissTo({
              pathname: "/achievements",
              params: userId ? { userId } : {},
            })
          }
        />
      </>
    );
  if (!a || !data.synced)
    return (
      <View style={styles.message}>
        {header}
        <Text role="heading">Your history is still syncing</Text>
      </View>
    );
  const { next } = a;
  const top = topTier(a);
  const openWorkout = (workoutId: string) =>
    router.push({
      // Cheers you gave are on a friend's workout.
      pathname:
        data.friend || a.id === "cheers_given"
          ? "/friend-workout/[id]"
          : "/history/[id]",
      params: { id: workoutId },
    });
  return (
    <ScrollView contentContainerStyle={[styles.screen, end]}>
      {header}
      <View
        style={styles.head}
        accessible
        accessibilityLabel={[toGo(a), progressText(a)]
          .filter(Boolean)
          .join(". ")}
      >
        {next ? (
          <Plate
            size={128}
            amount={amountSoFar(a)}
            look="ahead"
            fraction={next.fraction}
          />
        ) : (
          top && <Plate size={128} amount={plateOf(a, top)} look="reached" />
        )}
        <View style={styles.grow}>
          <Text role="title">{toGo(a) ?? progressText(a)}</Text>
          {next && <Text role="small">{progressText(a)}</Text>}
        </View>
      </View>
      {a.tiers.map((tier) => {
        const { earned } = tier;
        const title = tierTitle(a, tier);
        const detail = tierDetail(a, tier, weightUnit);
        const when = earned
          ? shortDateLabel(Date.parse(earned.earnedAt), nowMs)
          : null;
        const label = [title, detail, earned ? `Reached ${when}` : "Not yet"]
          .filter(Boolean)
          .join(". ");
        const row = (
          <>
            <Plate
              size={64}
              amount={plateOf(a, tier)}
              look={earned ? "reached" : "ahead"}
              fraction={tier.id === next?.tierId ? next.fraction : 0}
            />
            <View style={styles.grow}>
              <Text style={styles.strong}>{title}</Text>
              {detail && <Text role="small">{detail}</Text>}
            </View>
            {when && <Text role="small">{when}</Text>}
          </>
        );
        return earned ? (
          <Pressable
            key={tier.id}
            feedback="dim"
            onPress={() => openWorkout(earned.workoutId)}
            accessibilityRole="button"
            accessibilityLabel={label}
            accessibilityHint="Opens the workout"
            style={styles.row}
          >
            {row}
          </Pressable>
        ) : (
          <View
            key={tier.id}
            accessible
            accessibilityLabel={label}
            style={styles.row}
          >
            {row}
          </View>
        );
      })}
      {top && (
        <Text role="small" style={styles.note}>
          {`Tap one to open the workout that got ${data.friend ? "them" : "you"} there.`}
        </Text>
      )}
    </ScrollView>
  );
}

const useStyles = themedStyles((c) => ({
  screen: {},
  message: { padding: 16 },
  head: {
    flexDirection: "row",
    alignItems: "center",
    gap: 16,
    padding: 16,
    marginBottom: 8,
    borderBottomWidth: 1,
    borderColor: c.line,
  },
  grow: { flex: 1, minWidth: 0, gap: 2 },
  strong: { fontWeight: "600" },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 14,
    paddingHorizontal: 16,
    paddingVertical: 7,
  },
  note: { paddingHorizontal: 16, paddingTop: 12 },
}));
