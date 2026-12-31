import { readRecap, type SqlDatabase } from "@lite/core";
import { Stack, useLocalSearchParams, useRouter } from "expo-router";
import { useCallback, useState } from "react";
import { ScrollView, View } from "react-native";
import { useAppStore } from "@/data/app-store";
import { LinkRow } from "@/friends/components";
import { useFocusedRead } from "@/friends/use-focused-read";
import { MONTHS_LONG, MONTHS_SHORT, spaceUnit } from "@/history/logic";
import {
  Block,
  FactRow,
  MonthCalendar,
  PeriodArrows,
  YearMonths,
} from "@/recap/components";
import {
  BLANK_TITLE,
  comparedWith,
  groupTitle,
  hasEarlier,
  liftLabel,
  periodFromParams,
  periodName,
  recapStats,
  recapTitle,
  serverNow,
} from "@/recap/logic";
import { FailedRead } from "@/ui/message-page";
import { ScreenTitle } from "@/ui/screen-title";
import { useListEnd } from "@/ui/tab-room";
import { Text, themedStyles } from "@/ui/theme";

/** Your month, or your year when the link has no month (docs/UI.md, "Recaps"). */
export default function RecapScreen() {
  const styles = useStyles();
  const end = useListEnd(32);
  const app = useAppStore();
  const router = useRouter();
  const params = useLocalSearchParams<{ year?: string; month?: string }>();
  const [period, setPeriod] = useState(() =>
    periodFromParams(params, Date.now()),
  );
  const read = useCallback(
    async (db: SqlDatabase, nowMs: number) => ({
      nowMs: await serverNow(db, nowMs),
      recap: await readRecap(db, { ownerId: app.ownerId, period, nowMs }),
      friends:
        (
          await db.get<{ n: number }>(
            "SELECT COUNT(*) AS n FROM owners WHERE self = 0",
          )
        )?.n ?? 0,
    }),
    [app.ownerId, period],
  );
  const { data, failure } = useFocusedRead(read, {
    errorTitle: "Couldn't load your recap",
    failsOnPage: true,
  });
  if (!data)
    return (
      <>
        <Stack.Screen options={{ title: BLANK_TITLE }} />
        {failure && <FailedRead {...failure} />}
      </>
    );

  // What's on screen follows the read, so a title never sits over another month's numbers.
  const { recap, nowMs } = data;
  const shown = recap.period;
  const name = periodName(shown, nowMs);
  const compared = comparedWith(recap, nowMs);
  const header = (
    <ScreenTitle
      title={recapTitle(recap, nowMs)}
      beside={84}
      // Which months there are isn't known before the first sync.
      headerRight={() =>
        recap.historyComplete && (
          <PeriodArrows
            period={shown}
            canGoBack={hasEarlier(recap)}
            canGoForward={recap.status === "complete"}
            onChange={setPeriod}
          />
        )
      }
    />
  );
  if (!recap.historyComplete)
    return (
      <View style={styles.message}>
        {header}
        <Text role="heading">Your history is still syncing</Text>
        <Text role="small">Your recap shows up once all of it is here.</Text>
      </View>
    );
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
            <View style={styles.stats}>
              {recapStats(recap, app.weightUnit).map((s) => (
                <View
                  key={s.label}
                  style={styles.stat}
                  accessible
                  accessibilityLabel={`${s.value} ${s.label}`}
                >
                  <Text role="date" numberOfLines={1} adjustsFontSizeToFit>
                    {spaceUnit(s.value)}
                  </Text>
                  <Text role="small">{s.label}</Text>
                </View>
              ))}
            </View>
            <Text role="small">
              {compared ??
                (shown.kind === "year"
                  ? "Your first year"
                  : "Your first month")}
            </Text>
          </Block>
          <Block title="Days trained">
            {shown.kind === "month" ? (
              <MonthCalendar
                year={shown.year}
                month={shown.month}
                trainedDays={recap.trainedDays}
              />
            ) : (
              <YearMonths
                trainedDays={recap.trainedDays}
                names={{ short: MONTHS_SHORT, long: MONTHS_LONG }}
                onOpen={(month) =>
                  router.push({
                    pathname: "/recap",
                    params: { year: shown.year, month },
                  })
                }
              />
            )}
          </Block>
          {recap.bestLifts.length > 0 && (
            <Block title="Best lifts">
              {recap.bestLifts.map((l) => (
                <FactRow
                  key={l.exerciseId}
                  label={l.exerciseName ?? "Unknown exercise"}
                  value={liftLabel(l, app.weightUnit)}
                />
              ))}
            </Block>
          )}
        </>
      )}
      {shown.kind === "month" && (
        <View style={styles.links}>
          {data.friends > 0 && (
            <LinkRow
              title={groupTitle(shown, nowMs)}
              accessibilityHint="Shows what you and your friends did"
              onPress={() =>
                router.push({
                  pathname: "/recap/group",
                  params: { year: shown.year, month: shown.month },
                })
              }
            />
          )}
          <View style={data.friends > 0 && styles.joined}>
            <LinkRow
              title={recapTitle(
                {
                  period: { kind: "year", year: shown.year },
                  status:
                    shown.year === new Date(nowMs).getFullYear()
                      ? "partial"
                      : "complete",
                },
                nowMs,
              )}
              accessibilityHint="Shows your year"
              onPress={() =>
                router.push({
                  pathname: "/recap",
                  params: { year: shown.year },
                })
              }
            />
          </View>
        </View>
      )}
    </ScrollView>
  );
}

const useStyles = themedStyles(() => ({
  screen: {},
  message: { padding: 16, gap: 6 },
  stats: { flexDirection: "row", flexWrap: "wrap", rowGap: 16, columnGap: 12 },
  stat: { flexBasis: "45%", flexGrow: 1, minWidth: 0 },
  links: { paddingHorizontal: 16 },
  // Two link rows share the line between them.
  joined: { marginTop: -1 },
}));
