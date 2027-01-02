// The month with your friends: everyone on one floor, each lit by their own month.
import type { Uuid } from "@lite/core";
import { useMemo, useState } from "react";
import {
  type LayoutChangeEvent,
  StyleSheet,
  useWindowDimensions,
  View,
} from "react-native";
import { useAppStore } from "@/data/app-store";
import { countLabel } from "@/friends/stats";
import { nameSize } from "@/routines/page";
import { useGlWorks } from "@/stage/gl-support";
import { StageBox } from "@/stage/stage-box";
import { useRoom } from "@/stage/use-room";
import { Haptic } from "@/ui/haptic";
import { Pressable } from "@/ui/pressable";
import { Text, themedStyles } from "@/ui/theme";
import { Ticks } from "@/ui/ticks";
import { Days, Huge, PeriodName, Swipe, Totals } from "./components";
import {
  bestThings,
  nameOf,
  nothingIn,
  periodKey,
  togetherLine,
} from "./logic";
import { frameOf, photoOf, spotsOf } from "./photo";
import type { FriendsData } from "./use-recaps";

const NO_EQUIPMENT: readonly never[] = [];
/** Room under their feet, for the one who steps forward. */
const FRONT = 54;
/** Above this many metres, a tap is for the back row. */
const HEADS = 1.85;
/** The biggest a month's name gets, without the line under it. */
const HEAD = 8 + 112 * 1.1;

/** A tap or a swipe asks one of them to step out. */
export function FriendsMonth({
  data,
  can,
  onStep,
}: {
  data: FriendsData;
  can: (by: 1 | -1) => boolean;
  onStep: (by: 1 | -1) => void;
}) {
  const styles = useStyles();
  const { ownerId, weightUnit: unit } = useAppStore();
  const { width, height, fontScale } = useWindowDimensions();
  const room = useRoom();
  const has3d = useGlWorks();
  const { recap } = data;
  const { members, totals, isEmpty } = recap;
  const [who, setWho] = useState<Uuid | null>(null);
  const index = members.findIndex((m) => m.owner.userId === who);
  const member = members[index];
  const best = useMemo(() => bestThings(recap, unit), [recap, unit]);
  // Close to what it will measure, so they start in place.
  const [top, setTop] = useState(Math.round(HEAD + 20 * fontScale));
  // The same for every month, as the 3D starts over when its size changes.
  const tall =
    HEAD + 24 * fontScale + Math.max(290, Math.min(370, height * 0.34));
  const spots = useMemo(() => spotsOf(members, ownerId), [members, ownerId]);
  const above = top - 12;
  const scene = useMemo(
    () =>
      photoOf(
        members,
        ownerId,
        spots,
        room,
        { top: above, bottom: FRONT },
        who,
      ),
    [members, ownerId, spots, room, above, who],
  );
  const frame = frameOf(spots);
  // Pixels to a metre, as the camera fits them, for the taps on people.
  const scale = Math.min(
    width / frame.width,
    (tall - above - FRONT) / frame.height,
  );
  // The camera looks at the middle of the free room. Their feet are under that.
  const floor = (above + tall - FRONT) / 2 + frame.middle * scale;
  const choose = (i: number) => {
    Haptic.tick();
    setWho(members[i]?.owner.userId ?? null);
  };
  const name = member && nameOf(member, ownerId);
  const size = nameSize(
    name ?? "",
    { width: width - 32, height: 76 },
    [30, 64],
  );
  const workouts = member?.recap.totals.workouts ?? 0;
  const thing = who === null ? undefined : best.get(who);
  const title =
    workouts === 0
      ? "No workouts to show"
      : (thing?.title ?? countLabel(workouts, "workout"));
  const detail =
    workouts === 0
      ? recap.status === "complete"
        ? ""
        : "There's still time"
      : (thing?.detail.replace("their", who === ownerId ? "your" : "their") ??
        "");
  return (
    <>
      {/* The photo is the month, so a swipe on it goes to the next one. Below it, to the next person. */}
      <Swipe at={periodKey(recap.period)} can={can} onStep={onStep}>
        <View style={has3d && { height: tall }}>
          {has3d && (
            <StageBox
              testID="recap-stage"
              nodes={NO_EQUIPMENT}
              scene={scene}
              style={StyleSheet.absoluteFill}
            />
          )}
          <View
            style={styles.hero}
            onLayout={(e: LayoutChangeEvent) =>
              setTop(Math.round(e.nativeEvent.layout.height))
            }
          >
            <PeriodName data={data} width={width - 32} />
          </View>
          {has3d &&
            members.map((m, i) => {
              const spot = spots.get(m.owner.userId);
              if (!spot) return null;
              const wide = Math.max(48, 0.62 * scale);
              const on = i === index;
              // Whoever stepped forward is where photoOf puts them.
              const x = on ? spot.x * 0.8 : spot.x;
              const lift = on ? 0 : spot.lift;
              // The back row is only tapped above the front one's heads.
              const tallest = Math.max(
                48,
                (lift ? lift + 2.05 - HEADS : HEADS) * scale,
              );
              return (
                <Pressable
                  key={m.owner.userId}
                  feedback="dim"
                  haptic="none"
                  onPress={() => choose(on ? -1 : i)}
                  accessibilityRole="button"
                  accessibilityState={{ selected: on }}
                  accessibilityLabel={`${nameOf(m, ownerId)}, ${countLabel(m.recap.totals.workouts, "workout")}`}
                  style={{
                    position: "absolute",
                    zIndex: on ? 1 : 0,
                    left: width / 2 + x * scale - wide / 2,
                    width: wide,
                    top: floor - (lift ? HEADS * scale : 0) - tallest,
                    height: tallest,
                  }}
                />
              );
            })}
        </View>
      </Swipe>
      <Ticks
        items={[
          { key: "all", name: "all of you" },
          ...members.map((m) => ({
            key: m.owner.userId,
            name: nameOf(m, ownerId),
          })),
        ]}
        index={index + 1}
        onPick={(i) => choose(i - 1)}
      />
      <Swipe
        at={member ? member.owner.userId : "all"}
        can={(by) => index + by >= -1 && index + by < members.length}
        onStep={(by) => setWho(members[index + by]?.owner.userId ?? null)}
      >
        <View
          accessibilityLiveRegion="polite"
          style={[styles.person, { minHeight: 74 + 48 * fontScale }]}
        >
          {name ? (
            <>
              <Text
                role="timer"
                // Fitted to the width, so the phone's text size can't make it bigger.
                allowFontScaling={false}
                // A long one takes two lines in the same room.
                style={{
                  fontSize: size,
                  lineHeight: size * 1.1,
                  minHeight: 72,
                  textAlignVertical: "center",
                }}
              >
                {name}
              </Text>
              <Text style={styles.strong}>{title}</Text>
              <Text style={styles.quiet}>{detail}</Text>
            </>
          ) : (
            <>
              <Huge width={width - 32} most={64}>
                {isEmpty
                  ? nothingIn(recap)
                  : countLabel(totals.workouts, "workout")}
              </Huge>
              {!isEmpty && (
                <Text style={styles.strong}>{togetherLine(recap)}</Text>
              )}
            </>
          )}
        </View>
      </Swipe>
      <Totals of={member?.recap ?? recap} like={recap} unit={unit} />
      <DaysTogether data={data} />
      <Text role="small" style={styles.note}>
        Private workouts aren't counted here.
      </Text>
    </>
  );
}

/** The days at least two of you trained on. */
function DaysTogether({ data: { recap, nowMs } }: { data: FriendsData }) {
  const styles = useStyles();
  const { period, sharedDays, members, status } = recap;
  if (period.kind !== "month" || sharedDays.length === 0) return null;
  return (
    <View style={styles.together}>
      <Text role="heading" accessibilityRole="header">
        {members.length === 2
          ? "Days you both trained"
          : "Days two or more trained"}
      </Text>
      <Days
        year={period.year}
        month={period.month}
        trainedDays={sharedDays}
        today={status === "partial" ? new Date(nowMs).getDate() : null}
      />
    </View>
  );
}

const useStyles = themedStyles((c) => ({
  hero: { paddingHorizontal: 16, paddingTop: 8 },
  strong: { fontWeight: "600" },
  quiet: { color: c.muted },
  person: { paddingHorizontal: 16 },
  together: { paddingHorizontal: 16, gap: 12 },
  note: { paddingHorizontal: 16 },
}));
