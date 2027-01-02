// Your month, your year and the month with your friends (docs/UI.md, "Recaps").
import { Stack, useRouter } from "expo-router";
import { type ReactNode, useLayoutEffect, useRef } from "react";
import { ScrollView, type ScrollViewInstance, View } from "react-native";
import { useHiddenFriends } from "@/friends/actions";
import { holdStills } from "@/stage/stills";
import { Button } from "@/ui/button";
import { FailedRead } from "@/ui/message-page";
import { ScreenTitle } from "@/ui/screen-title";
import { Segmented } from "@/ui/segmented";
import { useListEnd } from "@/ui/tab-room";
import { Text, themedStyles } from "@/ui/theme";
import { PeriodArrows } from "./components";
import { FriendsMonth } from "./friends";
import { canStep, shiftPeriod } from "./logic";
import { type PageName, type RecapData, useRecaps } from "./use-recaps";
import { You } from "./you";

/** Before the first sync there may be nobody here yet, not even you. */
const isSynced = (data: RecapData): boolean =>
  data.page === "friends"
    ? data.recap.members.length > 0 &&
      data.recap.members.every((m) => m.recap.historyComplete)
    : data.recap.historyComplete;

export function RecapPage({ opens }: { opens: "own" | "friends" }) {
  const styles = useStyles();
  const end = useListEnd(32);
  const router = useRouter();
  const removedIds = useHiddenFriends();
  const { data, failure, go } = useRecaps(opens);
  const scroll = useRef<ScrollViewInstance>(null);
  const tab = data?.page;
  // Another tab starts at its top. Another month stays where you were.
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs as the tab changes
  useLayoutEffect(() => {
    scroll.current?.scrollTo({ y: 0, animated: false });
  }, [tab]);
  if (!data)
    return (
      <>
        <Stack.Screen options={{ title: "Recap" }} />
        {failure && <FailedRead {...failure} />}
      </>
    );

  // What's on screen follows the read, so a tab never sits over another page's numbers.
  const { page, recap, friends } = data;
  const synced = isSynced(data);
  const can = (by: 1 | -1) => canStep(recap, by);
  const step = (by: 1 | -1) => go(page, shiftPeriod(recap.period, by));
  const message = (title: string, text: string, action?: ReactNode) => (
    <View style={styles.message}>
      <Text role="heading">{title}</Text>
      <Text role="small">{text}</Text>
      {action && <View style={styles.action}>{action}</View>}
    </View>
  );
  /** What it says in place of a recap. */
  const instead = () => {
    if (!synced)
      return message(
        "Your history is still syncing",
        "This shows up once all of it is here.",
      );
    if (data.page === "friends") {
      const { members } = data.recap;
      if (members.length < 2)
        return message(
          "Only you so far",
          "With a friend here, this shows what you did together.",
          <Button
            label="Invite a friend"
            onPress={() => router.push("/add-friend")}
          />,
        );
      // Someone you just removed is still in the totals until the next sync.
      if (members.some((m) => removedIds.has(m.owner.userId)))
        return message(
          "Updating your friends",
          "This shows up after the next sync.",
        );
    }
    return null;
  };
  const note = instead();
  return (
    <View style={styles.page}>
      <ScreenTitle
        title="Recap"
        beside={84}
        // No month to step from while there's only a message.
        headerRight={() =>
          !note && (
            <PeriodArrows
              period={recap.period}
              canGoBack={can(-1)}
              canGoForward={can(1)}
              onStep={step}
            />
          )
        }
      />
      <View style={styles.tabs}>
        <Segmented<PageName>
          label="Recap"
          value={page}
          onChange={(next) => go(next)}
          options={[
            { value: "month", label: "Month" },
            { value: "year", label: "Year" },
            ...(friends > 0 || page === "friends"
              ? [{ value: "friends" as const, label: "Friends" }]
              : []),
          ]}
        />
      </View>
      {note ?? (
        <ScrollView
          ref={scroll}
          contentContainerStyle={[styles.scroll, end]}
          onScroll={holdStills}
          scrollEventThrottle={16}
        >
          {data.page === "friends" ? (
            <FriendsMonth data={data} can={can} onStep={step} />
          ) : (
            <You data={data} can={can} onStep={step} go={go} />
          )}
        </ScrollView>
      )}
    </View>
  );
}

const useStyles = themedStyles(() => ({
  page: { flex: 1 },
  tabs: { paddingHorizontal: 16, paddingTop: 4 },
  message: { padding: 16, gap: 6 },
  action: { marginTop: 12, alignItems: "flex-start" },
  scroll: { gap: 24 },
}));
