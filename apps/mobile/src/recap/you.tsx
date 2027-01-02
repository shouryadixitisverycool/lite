// Your month or your year: you, lit by what you trained.
import { muscleLabel, type Recap, type RecapPeriod } from "@lite/core";
import { useMemo, useRef, useState } from "react";
import { useWindowDimensions, View } from "react-native";
import { useAppStore } from "@/data/app-store";
import { countLabel, groupDigits } from "@/friends/stats";
import { MONTHS_LONG, MONTHS_SHORT } from "@/history/logic";
import { More } from "@/home/section-head";
import { usePan } from "@/iron/use-pan";
import type { Scene } from "@/stage/engine";
import { useGlWorks } from "@/stage/gl-support";
import { bestSide } from "@/stage/heat";
import { me } from "@/stage/people";
import { figureSpec, standing } from "@/stage/person-figure";
import { wordsPart } from "@/stage/person-panel";
import { StageBox } from "@/stage/stage-box";
import { useRoom } from "@/stage/use-room";
import { Haptic } from "@/ui/haptic";
import { useLargeText } from "@/ui/large-text";
import { Pressable } from "@/ui/pressable";
import { Text, themedStyles } from "@/ui/theme";
import { Days, Huge, PeriodName, Swipe, Totals } from "./components";
import { LiftRow } from "./lifts";
import {
  compareLine,
  heatOfRecap,
  nothingIn,
  onlyMuscle,
  periodKey,
} from "./logic";
import type { Go, OwnData } from "./use-recaps";

const NO_EQUIPMENT: readonly never[] = [];

type Pick = { muscle: string } | { month: number };

/** They're one page, so the body stays where it is from month to year. */
export function You({
  data,
  can,
  onStep,
  go,
}: {
  data: OwnData;
  can: (by: 1 | -1) => boolean;
  onStep: (by: 1 | -1) => void;
  go: Go;
}) {
  const styles = useStyles();
  const { weightUnit: unit } = useAppStore();
  const { width, height, fontScale } = useWindowDimensions();
  const room = useRoom();
  const has3d = useGlWorks();
  const { recap, months, nowMs, page } = data;
  const { period, isEmpty } = recap;
  const about = periodKey(period);
  // A pick belongs to the period it was made in.
  const [held, setHeld] = useState<{ about: string; pick: Pick }>();
  const pick = held?.about === about ? held.pick : null;
  const choose = (next: Pick | null) => {
    Haptic.tick();
    setHeld(next ? { about, pick: next } : undefined);
  };
  const monthAt = pick && "month" in pick ? pick.month : null;
  const month = monthAt === null ? null : (months[monthAt] ?? null);
  const shown: Recap = month ?? recap;
  const muscle = pick && "muscle" in pick ? pick.muscle : null;
  const heat = useMemo(
    () => (muscle ? onlyMuscle(muscle) : heatOfRecap(shown)),
    [muscle, shown],
  );
  const beside = wordsPart(fontScale, useLargeText(), width);
  // Without 3D there's nothing beside the words.
  const part = has3d ? beside : 1;
  const tall = has3d ? Math.max(440, Math.min(540, height * 0.56)) : 0;
  const scene = useMemo((): Scene => {
    const person = me();
    return {
      room,
      subject: about,
      figures: [
        {
          id: person.id,
          person,
          at: [0, 0],
          ...figureSpec(standing(heat), false),
          yaw: bestSide(heat) === "back" ? Math.PI - 0.35 : 0.35,
        },
      ],
      camera: { at: [0, 0.93, 0], height: 2.1, width: 0.95, pitch: 0.12 },
      inset: { top: 100, bottom: 8, left: width * part, right: 0 },
      floor: { radius: 0.6 },
    };
  }, [heat, room, width, part, about]);
  const column = (width - 32) * part;
  const line = isEmpty ? null : compareLine(recap, nowMs);
  const rows = Array.from(
    { length: Math.min(3, recap.muscles.length) },
    (_, i) => shown.muscles[i],
  );
  const { workouts } = shown.totals;
  return (
    <>
      <Swipe at={about} can={can} onStep={onStep}>
        <View style={[styles.hero, { minHeight: tall }]}>
          {has3d && (
            <StageBox
              testID="recap-stage"
              nodes={NO_EQUIPMENT}
              scene={scene}
              style={[styles.stage, { height: tall }]}
            />
          )}
          <PeriodName
            data={data}
            width={width - 32}
            month={month && monthAt !== null ? MONTHS_LONG[monthAt] : undefined}
          />
          <View style={{ width: column }}>
            {isEmpty ? (
              <Text role="title">{nothingIn(recap)}</Text>
            ) : (
              <View
                accessible
                // Says a picked month's number.
                accessibilityLiveRegion="polite"
                accessibilityLabel={[
                  countLabel(workouts, "workout"),
                  !month && line,
                ]
                  .filter(Boolean)
                  .join(", ")}
              >
                <Huge
                  width={column}
                  most={96}
                  like={groupDigits(recap.totals.workouts)}
                >
                  {groupDigits(workouts)}
                </Huge>
                <Text>{workouts === 1 ? "workout" : "workouts"}</Text>
                {/* It's about the whole year, but a picked month keeps its room. */}
                {line && (
                  <Text role="small" style={month && styles.unseen}>
                    {line}
                  </Text>
                )}
              </View>
            )}
            {rows.length > 0 && (
              <View style={styles.muscles}>
                {rows.map((m, i) => {
                  if (!m)
                    return (
                      <View
                        // biome-ignore lint/suspicious/noArrayIndexKey: only room, for a month with fewer
                        key={i}
                        accessibilityElementsHidden
                        importantForAccessibility="no-hide-descendants"
                        style={styles.muscle}
                      >
                        <Text> </Text>
                        <Text role="small"> </Text>
                      </View>
                    );
                  const on = m.muscle === muscle;
                  const name = muscleLabel(m.muscle);
                  return (
                    <Pressable
                      key={m.muscle}
                      haptic="none"
                      feedback="dim"
                      disabled={month !== null || !has3d}
                      onPress={() => choose(on ? null : { muscle: m.muscle })}
                      accessibilityRole="button"
                      accessibilityState={{ selected: on }}
                      accessibilityLabel={`${name}, ${countLabel(m.sets, "set")}`}
                      accessibilityHint={
                        month || !has3d ? undefined : "Shows it on your body"
                      }
                      style={styles.muscle}
                    >
                      <Text
                        // A long name gets smaller before it breaks in two.
                        maxFontSizeMultiplier={Math.max(
                          1,
                          column / (name.length * 9.4),
                        )}
                        style={[styles.strong, muscle && !on && styles.quiet]}
                      >
                        {name}
                      </Text>
                      <Text role="small">{countLabel(m.sets, "set")}</Text>
                    </Pressable>
                  );
                })}
              </View>
            )}
          </View>
        </View>
      </Swipe>
      {page === "year" && !isEmpty && (
        <Rail
          data={data}
          picked={monthAt}
          hint={
            has3d
              ? "Tap a month to see it on your body"
              : "Tap a month to see it"
          }
          onPick={(m) => choose(m === null ? null : { month: m })}
          onOpen={(m) =>
            go("month", { kind: "month", year: period.year, month: m + 1 })
          }
        />
      )}
      {!isEmpty && <Totals of={shown} like={recap} unit={unit} />}
      {period.kind === "month" && (
        <View style={styles.block}>
          <Days
            year={period.year}
            month={period.month}
            trainedDays={recap.trainedDays}
            today={
              recap.status === "partial" ? new Date(nowMs).getDate() : null
            }
          />
        </View>
      )}
      <LiftRow
        // They stay the year's while a month is picked.
        title={
          period.kind === "year" ? `Best lifts of ${period.year}` : "Best lifts"
        }
        lifts={recap.bestLifts}
        customs={data.customs}
        unit={unit}
      />
    </>
  );
}

const RAIL = 84;

/** The year's months as one line of bars. Drag along it and the body follows. */
export function Rail({
  data: { months, nowMs, recap },
  picked,
  hint,
  onPick,
  onOpen,
}: {
  data: {
    months: OwnData["months"];
    nowMs: number;
    recap: { period: RecapPeriod };
  };
  picked: number | null;
  hint: string;
  onPick: (month: number | null) => void;
  onOpen: (month: number) => void;
}) {
  const styles = useStyles();
  const { width } = useWindowDimensions();
  const counts = months.map((m) => m?.totals.workouts ?? 0);
  const most = Math.max(1, ...counts);
  const step = (width - 32) / 12;
  const first = counts.findIndex((n) => n > 0);
  const now = new Date(nowMs);
  const last = recap.period.year === now.getFullYear() ? now.getMonth() : 11;
  const near = (x: number) =>
    Math.max(0, Math.min(11, Math.floor((x - 16) / step)));
  // More than one move can come before the pick is drawn.
  const at = useRef(picked);
  at.current = picked;
  const follow = ({ x }: { x: number }) => {
    const m = near(x);
    if (m === at.current || !counts[m]) return;
    at.current = m;
    onPick(m);
  };
  const pan = usePan({
    origin: useRef({ x: 0, y: 0 }),
    axis: "x",
    onStart: follow,
    onMove: follow,
  });
  return (
    <View>
      <View style={styles.rail} {...pan}>
        {counts.map((n, m) => (
          <Pressable
            key={MONTHS_SHORT[m]}
            haptic="none"
            feedback="dim"
            disabled={n === 0}
            onPress={() => onPick(picked === m ? null : m)}
            accessibilityRole="button"
            accessibilityState={{ selected: picked === m, disabled: n === 0 }}
            accessibilityLabel={`${MONTHS_LONG[m]}, ${countLabel(n, "workout")}`}
            style={styles.slot}
          >
            <View
              style={[
                styles.bar,
                { height: n === 0 ? 2 : 10 + (RAIL - 10) * (n / most) },
                n > 0 &&
                  (picked === null || picked === m
                    ? styles.barOn
                    : styles.barOff),
              ]}
            />
            <Text
              role="minimum"
              maxFontSizeMultiplier={1.3}
              style={[
                picked === m && styles.letterOn,
                (m < first || m > last) && styles.faint,
              ]}
            >
              {MONTHS_SHORT[m]?.[0]}
            </Text>
          </Pressable>
        ))}
      </View>
      {/* Always there, so a pick moves nothing. */}
      <View style={styles.open}>
        {picked === null ? (
          <Text role="small">{hint}</Text>
        ) : (
          <More
            label={`Open ${MONTHS_LONG[picked]}`}
            onPress={() => onOpen(picked)}
          />
        )}
      </View>
    </View>
  );
}

const useStyles = themedStyles((c) => ({
  hero: { paddingHorizontal: 16, paddingTop: 8, gap: 12 },
  stage: { position: "absolute", top: 0, left: 0, right: 0 },
  strong: { fontWeight: "600" },
  quiet: { color: c.muted },
  unseen: { opacity: 0 },
  faint: { color: c.faint },
  muscles: { marginTop: 12 },
  muscle: { minHeight: 48, justifyContent: "center", paddingVertical: 2 },
  block: { paddingHorizontal: 16 },
  rail: { flexDirection: "row", paddingHorizontal: 16 },
  slot: {
    flex: 1,
    height: RAIL + 28,
    alignItems: "center",
    justifyContent: "flex-end",
    gap: 6,
  },
  bar: {
    alignSelf: "stretch",
    marginHorizontal: 3,
    borderRadius: 4,
    backgroundColor: c.line,
  },
  barOn: { backgroundColor: c.accent },
  barOff: { backgroundColor: c.secondary },
  letterOn: { color: c.text, fontWeight: "600" },
  open: { minHeight: 48, paddingHorizontal: 16, justifyContent: "center" },
}));
