import { type RecapPeriod, readGroupRecap, type SqlDatabase } from "@lite/core";
import { Stack, useLocalSearchParams, useRouter } from "expo-router";
import { useCallback, useState } from "react";
import { ScrollView, View } from "react-native";
import { useAppStore } from "@/data/app-store";
import { useHiddenFriends } from "@/friends/actions";
import { useFocusedRead } from "@/friends/use-focused-read";
import { Block, FactRow, PeriodArrows, PersonBar } from "@/recap/components";
import {
  BLANK_TITLE,
  currentMonth,
  groupSummary,
  groupTitle,
  hasEarlier,
  mostOf,
  periodFromParams,
  periodName,
  serverNow,
} from "@/recap/logic";
import { Button } from "@/ui/button";
import { FailedRead } from "@/ui/message-page";
import { ScreenTitle } from "@/ui/screen-title";
import { useListEnd } from "@/ui/tab-room";
import { Text, themedStyles } from "@/ui/theme";

/** What you and your friends did in one month, with names (docs/UI.md, "Recaps"). In the friends' order, not ranked. */
export default function GroupRecapScreen() {
  const styles = useStyles();
  const end = useListEnd(32);
  const app = useAppStore();
  const router = useRouter();
  const removedIds = useHiddenFriends();
  const params = useLocalSearchParams<{ year?: string; month?: string }>();
  const [period, setPeriod] = useState<RecapPeriod>(() => {
    const now = Date.now();
    const asked = periodFromParams(params, now);
    return asked.kind === "month" ? asked : currentMonth(now);
  });
  const read = useCallback(
    async (db: SqlDatabase, nowMs: number) => ({
      nowMs: await serverNow(db, nowMs),
      recap: await readGroupRecap(db, { period, nowMs }),
    }),
    [period],
  );
  const { data, failure } = useFocusedRead(read, {
    errorTitle: "Couldn't load this month",
    failsOnPage: true,
  });
  if (!data)
    return (
      <>
        <Stack.Screen options={{ title: BLANK_TITLE }} />
        {failure && <FailedRead {...failure} />}
      </>
    );

  const { recap, nowMs } = data;
  const { members } = recap;
  const name = periodName(recap.period, nowMs);
  // Before the first sync there may be nobody here yet, not even you.
  const synced =
    members.length > 0 && members.every((m) => m.recap.historyComplete);
  const header = (
    <ScreenTitle
      title={groupTitle(recap.period, nowMs)}
      beside={84}
      // Which months there are isn't known before the first sync.
      headerRight={() =>
        synced && (
          <PeriodArrows
            period={recap.period}
            canGoBack={members.some((m) => hasEarlier(m.recap))}
            canGoForward={recap.status === "complete"}
            onChange={setPeriod}
          />
        )
      }
    />
  );
  const message = (title: string, text: string, addFriend = false) => (
    <View style={styles.message}>
      {header}
      <Text role="heading">{title}</Text>
      <Text role="small">{text}</Text>
      {addFriend && (
        <View style={styles.action}>
          <Button
            label="Invite a friend"
            onPress={() => router.push("/add-friend")}
          />
        </View>
      )}
    </View>
  );
  if (!synced)
    return message(
      "Your history is still syncing",
      "This shows up once all of it is here.",
    );
  if (members.length < 2)
    return message(
      "Only you so far",
      "With a friend here, this shows what you did together.",
      true,
    );
  // Someone you just removed is still in the totals until the next sync.
  if (members.some((m) => removedIds.has(m.owner.userId)))
    return message(
      "Updating your friends",
      "This shows up after the next sync.",
    );

  const most = mostOf(recap, app.ownerId, app.weightUnit);
  const max = Math.max(...members.map((m) => m.recap.totals.workouts));
  return (
    <ScrollView contentContainerStyle={[styles.screen, end]}>
      {header}
      {recap.isEmpty ? (
        <Block first>
          <Text role="heading">
            {recap.status === "complete"
              ? `No workouts in ${name}`
              : `No workouts in ${name} yet`}
          </Text>
        </Block>
      ) : (
        <>
          <Block first>
            <View
              accessible
              accessibilityLabel={`${recap.totals.workouts} ${groupSummary(recap)}`}
            >
              <Text role="readout" style={styles.total}>
                {recap.totals.workouts}
              </Text>
              <Text role="small">{groupSummary(recap)}</Text>
            </View>
          </Block>
          <Block title="Workouts">
            {members.map(({ owner, recap: r }) => (
              <PersonBar
                key={owner.userId}
                name={owner.userId === app.ownerId ? "You" : owner.displayName}
                self={owner.userId === app.ownerId}
                count={r.totals.workouts}
                max={max}
              />
            ))}
          </Block>
          <Block title="Most of">
            {most.map((m) => (
              <FactRow
                key={m.label}
                label={m.label}
                value={m.who}
                detail={m.value}
              />
            ))}
            <FactRow
              label={
                members.length === 2
                  ? "Days you both trained"
                  : "Days two or more trained"
              }
              value={String(recap.sharedDays.length)}
            />
          </Block>
        </>
      )}
      <Text role="small" style={styles.note}>
        Private workouts aren't counted here.
      </Text>
    </ScrollView>
  );
}

const useStyles = themedStyles(() => ({
  screen: {},
  message: { padding: 16, gap: 6 },
  action: { marginTop: 12, alignItems: "flex-start" },
  total: { lineHeight: 88 },
  note: { paddingHorizontal: 16 },
}));
