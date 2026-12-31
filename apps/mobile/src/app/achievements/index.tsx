import type { Achievement } from "@lite/core";
import { useLocalSearchParams, useRouter } from "expo-router";
import { ScrollView, View } from "react-native";
import { AchievementTile, Plate, PlateGrid } from "@/achievements/components";
import {
  collection,
  nameOf,
  plateOf,
  progressText,
  toGo,
} from "@/achievements/logic";
import { useAchievements } from "@/achievements/use-achievements";
import { useLargeText } from "@/ui/large-text";
import { FailedRead, MessagePage } from "@/ui/message-page";
import { Pressable } from "@/ui/pressable";
import { ScreenTitle } from "@/ui/screen-title";
import { useListEnd } from "@/ui/tab-room";
import { Text, themedStyles } from "@/ui/theme";

/** Every achievement, yours or a friend's (docs/UI.md, "Achievements"): the closest one, the ones reached, then the rest. */
export default function AchievementsScreen() {
  const styles = useStyles();
  const end = useListEnd(32);
  const large = useLargeText();
  const router = useRouter();
  const { userId } = useLocalSearchParams<{ userId?: string }>();
  const { data, failure } = useAchievements(userId);
  const header = (
    <ScreenTitle
      title={data?.friend ? `${data.friend}'s achievements` : "Achievements"}
    />
  );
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
  if (!data.synced)
    return (
      <View style={styles.message}>
        {header}
        <Text role="heading">Your history is still syncing</Text>
        <Text role="small">Achievements show up once all of it is here.</Text>
      </View>
    );
  const open = (id: string) =>
    router.push({
      pathname: "/achievements/[id]",
      params: { id, ...(userId && { userId }) },
    });
  const { nextUp, yours, notYet } = collection(data.list);
  const section = (title: string, list: readonly Achievement[]) =>
    list.length > 0 && (
      <View style={styles.section}>
        <Text role="heading" accessibilityRole="header">
          {title}
        </Text>
        <PlateGrid>
          {list.map((a) => (
            <AchievementTile
              key={a.id}
              achievement={a}
              onPress={() => open(a.id)}
            />
          ))}
        </PlateGrid>
      </View>
    );
  return (
    <ScrollView contentContainerStyle={[styles.screen, end]}>
      {header}
      {nextUp?.next && (
        <View style={styles.section}>
          <Text role="heading" accessibilityRole="header">
            Next up
          </Text>
          <Pressable
            feedback="dim"
            onPress={() => open(nextUp.id)}
            accessibilityRole="button"
            accessibilityLabel={`${nameOf(nextUp)}. ${toGo(nextUp)}. ${progressText(nextUp)}`}
            style={[styles.nextUp, large && styles.nextUpLarge]}
          >
            <Plate
              size={120}
              amount={plateOf(nextUp, {
                ...nextUp.next,
                id: nextUp.next.tierId,
              })}
              look="ahead"
              fraction={nextUp.next.fraction}
            />
            <View style={!large && styles.grow}>
              <Text role="title">{toGo(nextUp)}</Text>
              <Text style={styles.strong}>{nameOf(nextUp)}</Text>
              <Text role="small">{progressText(nextUp)}</Text>
            </View>
          </Pressable>
        </View>
      )}
      {section(data.friend ? "Reached" : "Yours", yours)}
      {section("Not yet", notYet)}
    </ScrollView>
  );
}

const useStyles = themedStyles(() => ({
  screen: { padding: 16, gap: 24 },
  message: { padding: 16, gap: 6 },
  section: { gap: 14 },
  nextUpLarge: { flexDirection: "column", alignItems: "flex-start" },
  nextUp: { flexDirection: "row", alignItems: "center", gap: 16 },
  grow: { flex: 1, minWidth: 0, gap: 2 },
  strong: { fontWeight: "600" },
}));
