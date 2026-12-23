import type { Uuid } from "@lite/core";
import { useFocusEffect, useLocalSearchParams, useRouter } from "expo-router";
import {
  type ComponentRef,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { AppState, Pressable, useWindowDimensions, View } from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import Animated, {
  runOnJS,
  useAnimatedReaction,
  useSharedValue,
  withSpring,
  withTiming,
} from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useAppStore } from "@/data/app-store";
import { beginFriendsRead, useHiddenFriends } from "@/friends/actions";
import { durationLabel } from "@/friends/logic";
import { countLabel, volumeLabel } from "@/friends/stats";
import { useFocusedRead } from "@/friends/use-focused-read";
import { compactVolume, monthTitle, shortDateLabel } from "@/history/logic";
import { useEngineState } from "@/settings/hooks";
import { Glyph } from "@/space/glyph";
import { Key } from "@/space/key";
import { LENS_HEIGHT, Lens } from "@/space/lens";
import { type Joint, useNest } from "@/space/nest";
import { growFrom, setOrigin } from "@/space/origin";
import { Page, Unread } from "@/space/page";
import { SPRING, useStill } from "@/space/reduce-motion";
import { useBack } from "@/space/use-back";
import { Haptic } from "@/ui/haptic";
import { Text, themedStyles, useColors } from "@/ui/theme";
import { useActive } from "@/workout/session";
import { ActiveLayers } from "./active-layers";
import { Lanes } from "./lanes";
import { PlanCards } from "./plan-cards";
import { readSpace, type SpaceData } from "./space-data";
import { STAGE_DOCK } from "./stage";
import { Timeline } from "./timeline";
import {
  dayToMs,
  liveTower,
  localDay,
  type Tower,
  tallness,
  weekRuns,
} from "./timeline-data";
import {
  anchorX,
  LEVEL,
  lanePlace,
  nearestStop,
  pixelsPerDay,
  planDay,
  slabHeight,
  towerAt,
} from "./view-model";

/** Live friends' clocks count minutes. */
const CLOCK_MS = 30_000;

/** Places a link can open the space at. */
export type Place = "week" | "year" | "plans" | "us" | "set";

/**
 * Home, history, routines, friends and the open workout are one place. Time
 * runs left to right, with plans past today. People stand behind each other.
 * Zooming goes from one set out to years.
 */
export function SpaceScreen() {
  const styles = useStyles();
  const c = useColors();
  const app = useAppStore();
  const router = useRouter();
  const still = useStill();
  const { width, height } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const { at, added, n } = useLocalSearchParams<{
    at?: Place;
    added?: string;
    n?: string;
  }>();
  const active = useActive();
  const session = active.session ?? null;
  const training = session !== null;

  const read = useCallback(
    async (db: Parameters<typeof readSpace>[0], nowMs: number) => {
      const landed = beginFriendsRead(app.sync);
      return { data: await readSpace(db, app.ownerId, nowMs), landed };
    },
    [app],
  );
  const {
    data: got,
    failure,
    nowMs,
    refresh,
  } = useFocusedRead(read, { errorTitle: "Couldn't load your training" });
  const landed = got?.landed;
  useEffect(() => landed?.(), [landed]);
  const data = got?.data;
  const openId = session?.view.id;
  // Starting, finishing and discarding change the towers. Logging a set only
  // changes the live one, which comes from the session.
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-read when the open workout changes
  useEffect(() => {
    void refresh();
  }, [openId, refresh]);

  // ---- Camera ----
  const today = Math.floor(localDay(nowMs || Date.now())) + 0.5;
  const level = useSharedValue<number>(training ? LEVEL.set : LEVEL.week);
  const cam = useSharedValue(today);
  const tilt = useSharedValue(0);
  const sceneH = height - insets.bottom - LENS_HEIGHT - 20;
  const floorY = sceneH - STAGE_DOCK - 54;
  const top = insets.top + 150;

  const [zone, setZone] = useState<number>(training ? LEVEL.set : LEVEL.week);
  useAnimatedReaction(
    () => Math.round(level.value),
    (now, before) => {
      if (now !== before) runOnJS(setZone)(now);
    },
  );
  const [up, setUp] = useState(false);
  useAnimatedReaction(
    () => tilt.value > 0.5,
    (now, before) => {
      if (before !== null && now !== before) runOnJS(setUp)(now);
    },
  );

  // Friends' minutes only show from the week out, so a set never pays for them.
  useFocusEffect(
    useCallback(() => {
      const t = setInterval(() => {
        if (level.value > 2.5 && AppState.currentState === "active")
          void refresh();
      }, CLOCK_MS);
      return () => clearInterval(t);
    }, [refresh, level]),
  );

  const move = useCallback(
    (v: { value: number }, to: number, velocity = 0) => {
      v.value = still
        ? withTiming(to, { duration: 0 })
        : withSpring(to, { ...SPRING, velocity });
    },
    [still],
  );
  // Raising everyone looks back over the days they trained, with today near the
  // right edge. Lowering returns to where you were, unless you moved since.
  const kept = useSharedValue<number | null>(null);
  const raise = useCallback(
    (on: boolean, from = level.value) => {
      "worklet";
      const go = (to: number) =>
        still ? withTiming(to, { duration: 0 }) : withSpring(to, SPRING);
      tilt.value = go(on ? 1 : 0);
      if (on && kept.value === null) {
        kept.value = cam.value;
        // Out at a year today is there already.
        const back =
          Math.max(0, width * 0.8 - anchorX(from, width)) /
          pixelsPerDay(from, width);
        cam.value = go(Math.min(cam.value, today - back));
      } else if (!on && kept.value !== null) {
        cam.value = go(kept.value);
        kept.value = null;
      }
    },
    [still, tilt, kept, cam, level, width, today],
  );
  const goTo = useCallback(
    (l: number) => {
      // Up close there's only you, so nothing may stay raised behind it.
      if (l < LEVEL.week && tilt.value > 0) raise(false);
      move(level, l);
    },
    [move, level, tilt, raise],
  );

  // ---- What's in the space ----
  const hidden = useHiddenFriends();
  const past = data?.mine ?? NO_TOWERS;
  const mine = useMemo(() => {
    if (!session) return past;
    const { view, entries, volumeG } = session;
    const read = past.find((t) => t.id === view.id);
    return [
      ...past.filter((t) => t !== read),
      liveTower(view, entries, volumeG, read?.claps ?? 0),
    ].sort((a, b) => a.startedMs - b.startedMs);
  }, [past, session]);
  // Where "today" is: on the open workout, else on today's last one, else on
  // the empty tile where the next one will stand.
  const home = useMemo(
    () =>
      (
        mine.findLast((t) => t.live) ??
        mine.findLast((t) => Math.floor(t.day) === Math.floor(today))
      )?.day ?? today,
    [mine, today],
  );
  const friends = useMemo(
    () =>
      (data?.friends ?? []).filter((f) => !hidden.has(f.overview.owner.userId)),
    [data, hidden],
  );
  const lanes = useMemo(
    () => [mine, ...friends.map((f) => f.towers)],
    [mine, friends],
  );
  const runs = useMemo(
    () => weekRuns(mine.filter((t) => !t.live).map((t) => t.day)),
    [mine],
  );
  const plans = data?.plans.plans ?? NO_PLANS;
  // Slabs as thick as they can be with the tallest tower still under the title.
  const slab = useMemo(() => {
    const most = Math.max(
      1,
      ...lanes.map((l) => Math.max(0, ...l.slice(-60).map(tallness))),
      ...plans.map((p) => p.sets),
    );
    return Math.min(28, Math.max(7, (floorY - top - 70) / most));
  }, [lanes, plans, floorY, top]);
  // Everywhere the camera comes to rest.
  const stops = useMemo(
    () => [
      ...new Set([...mine.map((t) => t.day), home]),
      ...plans.map((_, i) => planDay(today, i)),
      planDay(today, plans.length),
    ],
    [mine, plans, today, home],
  );
  const stopList = useMemo(() => [...stops].sort((a, b) => a - b), [stops]);

  // The thing the camera is on, one tick each time it changes.
  const [focusDay, setFocusDay] = useState(today);
  const focused = useRef(today);
  const onFocus = useCallback((d: number, quiet = false) => {
    if (d === focused.current) return;
    focused.current = d;
    setFocusDay(d);
    if (!quiet) Haptic.tick();
  }, []);
  useAnimatedReaction(
    () => nearestStop(stopList, cam.value),
    (now, before) => {
      if (before !== null && now !== before) runOnJS(onFocus)(now);
    },
    [stopList],
  );
  const focus = mine[towerAt(mine, focusDay, 0.01)] ?? null;
  // What the camera rested on can go. Today moves onto a workout that starts,
  // and a deleted one leaves a gap: rest on what's next to it.
  const homeWas = useRef(home);
  const drawn = useRef(false);
  useEffect(() => {
    const was = homeWas.current;
    const first = !drawn.current;
    homeWas.current = home;
    drawn.current = data !== undefined;
    if (kept.value === was) kept.value = home;
    if (tilt.value > 0.5 || stopList.includes(focusDay)) return;
    const to = focusDay === was ? home : nearestStop(stopList, focusDay);
    onFocus(to, true);
    // Nothing has been on screen yet, so there's nothing to move from.
    if (first) cam.value = to;
    else move(cam, to);
  }, [stopList, focusDay, home, data, move, cam, tilt, kept, onFocus]);

  // ---- Arriving ----
  const place = `${at ?? ""}:${n ?? ""}`;
  // biome-ignore lint/correctness/useExhaustiveDependencies: a link moves the camera once
  useEffect(() => {
    if (!at) return;
    if (at === "set") return training ? goTo(LEVEL.set) : undefined;
    goTo(at === "year" ? LEVEL.year : LEVEL.week);
    kept.value = null;
    cam.value = home;
    if (at === "us") return raise(true, LEVEL.week);
    move(tilt, 0);
    if (at !== "plans") return;
    onFocus(planDay(today, 0), true);
    move(cam, planDay(today, 0));
  }, [place]);

  // A workout that just opened takes you to it. One that ended lets you out.
  const workoutId = session?.view.id ?? null;
  const known = useRef<Uuid | null | undefined>(undefined);
  const hadSets = useRef(false);
  const hasSets = (session?.total ?? 0) > 0;
  useEffect(() => {
    if (active.session === undefined) return;
    const before = known.current;
    known.current = workoutId;
    const first = hasSets && !hadSets.current;
    hadSets.current = hasSets;
    if (before === workoutId) {
      // The first exercise went into an empty workout: on to its first set.
      if (first && workoutId !== null) move(level, LEVEL.set);
      return;
    }
    if (workoutId === null) {
      // Nothing open at launch: stay where the link pointed.
      if (before === undefined) return;
      move(level, LEVEL.week);
      move(cam, home);
      return;
    }
    // Launched by a link to somewhere else: the link wins.
    if (before === undefined && at && at !== "set") return;
    // Already open at launch: just be there. Opened now: dive in.
    const to = hasSets ? LEVEL.set : LEVEL.session;
    if (before === undefined) level.value = to;
    else move(level, to);
    tilt.value = 0;
    kept.value = null;
  }, [
    active.session,
    workoutId,
    hasSets,
    level,
    cam,
    tilt,
    kept,
    home,
    move,
    at,
  ]);

  useFocusEffect(
    useCallback(() => {
      void active.refresh();
    }, [active.refresh]),
  );

  // ---- Back is out, one step ----
  useBack(
    useCallback(() => {
      if (tilt.value > 0.5) {
        raise(false);
        return true;
      }
      const l = Math.round(level.value);
      if (l >= LEVEL.year) return false;
      goTo(l + 1);
      return true;
    }, [tilt, level, raise, goTo]),
  );

  // ---- Opening a workout from its tower ----
  const towerRect = useCallback(
    (t: Tower, lane: number) => {
      const p = lanePlace(lane, lanes.length, tilt.value, floorY, top);
      const depth = p.scale + (1 - p.scale) * tilt.value;
      const ppd = pixelsPerDay(level.value, width);
      const w = Math.max(6, ppd * 0.66 * p.wide);
      const h = t.sets * slabHeight(level.value, slab) * p.scale;
      return {
        x:
          anchorX(level.value, width) +
          (t.day - cam.value) * ppd * depth -
          w / 2,
        y: p.y - h,
        w,
        h: Math.max(12, h),
      };
    },
    [lanes.length, tilt, floorY, top, level, width, cam, slab],
  );
  const openMine = useCallback(
    (t: Tower) => {
      if (t.live) return goTo(LEVEL.set);
      Haptic.zoomIn();
      setOrigin(towerRect(t, 0));
      router.push({ pathname: "/history/[id]", params: { id: t.id } });
    },
    [goTo, router, towerRect],
  );
  const go = useCallback(
    (l: number) => {
      if (training || l >= LEVEL.week) return goTo(l);
      goTo(LEVEL.week);
      if (focus) openMine(focus);
    },
    [training, goTo, focus, openMine],
  );

  const tapAt = useCallback(
    (x: number, y: number) => {
      const ppd = pixelsPerDay(level.value, width);
      // Which lane's ground is under the finger, front lanes first.
      let lane = 0;
      if (tilt.value > 0.5)
        for (let i = 0; i < lanes.length; i++) {
          const p = lanePlace(i, lanes.length, 1, floorY, top);
          if (y <= p.y + 14) lane = i;
        }
      const p = lanePlace(lane, lanes.length, tilt.value, floorY, top);
      const depth = p.scale + (1 - p.scale) * tilt.value;
      const day = cam.value + (x - anchorX(level.value, width)) / (ppd * depth);
      const list = lanes[lane] ?? NO_TOWERS;
      const t = list[towerAt(list, day, Math.max(0.5, 16 / ppd))];
      if (!t) return;
      if (lane > 0) {
        Haptic.zoomIn();
        setOrigin(towerRect(t, lane));
        return router.push({
          pathname: "/friend-workout/[id]",
          params: { id: t.id },
        });
      }
      // From far out, a tap brings you closer. Up close it goes in.
      if (level.value > 3.4) {
        move(cam, t.day);
        return goTo(LEVEL.week);
      }
      openMine(t);
    },
    [
      lanes,
      level,
      width,
      tilt,
      floorY,
      top,
      cam,
      towerRect,
      router,
      move,
      goTo,
      openMine,
    ],
  );

  // ---- Fingers ----
  const first = Math.min(today, mine[0]?.day ?? today);
  const lastStop = planDay(today, plans.length);
  const axis = useSharedValue<"" | "x" | "y">("");
  const from = useSharedValue(0);
  const people = friends.length > 0;
  const timelineOn = zone >= LEVEL.week;
  const farOut = zone >= LEVEL.year;
  const pan = useMemo(
    () =>
      Gesture.Pan()
        .maxPointers(1)
        .minDistance(8)
        .enabled(timelineOn)
        .onStart(() => {
          axis.value = "";
        })
        .onUpdate((e) => {
          if (axis.value === "") {
            // Both are still zero when the pan starts, so wait to see where it goes.
            if (Math.hypot(e.translationX, e.translationY) < 3) return;
            axis.value =
              Math.abs(e.translationX) >= Math.abs(e.translationY) ? "x" : "y";
            from.value = axis.value === "x" ? cam.value : tilt.value;
          }
          if (axis.value === "x") {
            const d =
              from.value - e.translationX / pixelsPerDay(level.value, width);
            cam.value =
              d < first
                ? first - (first - d) * 0.3
                : d > lastStop
                  ? lastStop + (d - lastStop) * 0.3
                  : d;
          } else
            tilt.value = Math.min(
              1.08,
              Math.max(-0.05, from.value + e.translationY / 300),
            );
        })
        .onEnd((e) => {
          if (axis.value === "x") {
            const ppd = pixelsPerDay(level.value, width);
            const v = -e.velocityX / ppd;
            // With everyone up there are other people's days to rest on too.
            const aim = cam.value + v * 0.22;
            const to =
              tilt.value > 0.5
                ? Math.max(first, Math.min(today, aim))
                : nearestStop(stopList, aim);
            if (tilt.value > 0.5) kept.value = nearestStop(stopList, to);
            cam.value = withSpring(to, {
              ...SPRING,
              stiffness: 120,
              damping: 22,
              velocity: v,
            });
          } else if (axis.value === "y") {
            raise(tilt.value + e.velocityY / 1400 > 0.5);
          }
        }),
    [
      timelineOn,
      axis,
      from,
      cam,
      tilt,
      level,
      width,
      first,
      lastStop,
      stopList,
      raise,
      kept,
      today,
    ],
  );
  // The timeline is a drawing, so a screen reader walks it from the title.
  const step = (by: -1 | 1) => {
    if (farOut) {
      // From years out, a month at a time.
      const far = focusDay + by * 30;
      return move(cam, nearestStop(stopList, far));
    }
    const i = stopList.indexOf(nearestStop(stopList, focusDay));
    const to = stopList[i + by];
    if (to !== undefined) move(cam, to);
  };
  const min = training ? LEVEL.set : focus ? LEVEL.session : LEVEL.week;
  const goRef = useRef(go);
  goRef.current = go;
  const settle = useCallback((l: number) => goRef.current(l), []);
  const pinch = useMemo(
    () =>
      Gesture.Pinch()
        .onStart(() => {
          from.value = level.value;
        })
        .onUpdate((e) => {
          const l = from.value - Math.log2(Math.max(0.05, e.scale)) * 1.15;
          const lo = training ? 0 : 2.6;
          level.value =
            l < lo ? lo - (lo - l) * 0.2 : l > 4.6 ? 4.6 + (l - 4.6) * 0.2 : l;
        })
        .onEnd((e) => {
          const l = level.value - e.velocity * 0.12;
          // Between a week and a year every scale is useful, so it stays put.
          if (l > 3.2 && l < 4.6) {
            level.value = withSpring(l, SPRING);
            return;
          }
          runOnJS(settle)(
            Math.min(4.6, Math.max(training ? 0 : 2, Math.round(l))),
          );
        }),
    [from, level, settle, training],
  );
  const tap = useMemo(
    () =>
      Gesture.Tap()
        .enabled(timelineOn)
        .maxDuration(260)
        .onEnd((e) => {
          runOnJS(tapAt)(e.x, e.y);
        }),
    [timelineOn, tapAt],
  );
  const hands = useMemo(
    () => Gesture.Simultaneous(pinch, Gesture.Exclusive(pan, tap)),
    [pinch, pan, tap],
  );

  // ---- The seam between the open workout and its tower ----
  const seam = useSharedValue<Joint>({
    near: { x: 0, y: 0, w: width, h: height },
    far: { x: width / 2 - 20, y: floorY - 120, w: 40, h: 120 },
  });
  const liveSets = session?.total ?? 0;
  useEffect(() => {
    const h = Math.max(40, liveSets * slab);
    seam.value = {
      near: { x: 0, y: 0, w: width, h: height },
      far: { x: width / 2 - 24, y: floorY - h, w: 48, h },
    };
  }, [seam, width, height, floorY, liveSets, slab]);
  const timelineStyle = useNest(level, LEVEL.week, width, height, null, seam);

  if (!data || active.session === undefined)
    return (
      <Page>
        <Unread
          failure={failure ?? active.failure}
          onRetry={() => {
            void refresh();
            void active.refresh();
          }}
        />
      </Page>
    );

  return (
    <GestureDetector gesture={hands}>
      <View style={styles.root} collapsable={false}>
        <Animated.View
          style={[styles.fill, timelineStyle]}
          pointerEvents={timelineOn ? "box-none" : "none"}
        >
          <Timeline
            lanes={lanes}
            plans={plans}
            runs={runs}
            slab={slab}
            today={today}
            home={home}
            cam={cam}
            level={level}
            tilt={tilt}
            width={width}
            height={height}
            floorY={floorY}
            top={top}
          />
          <PlanCards
            plans={data.plans}
            slab={slab}
            today={today}
            cam={cam}
            level={level}
            tilt={tilt}
            width={width}
            floorY={floorY}
            onChanged={refresh}
          />
          <Header
            focus={focus}
            focusDay={focusDay}
            today={today}
            farOut={farOut}
            up={up}
            data={data}
            mine={mine}
            nowMs={nowMs}
            top={insets.top}
            onOpen={(t) => (farOut ? goTo(LEVEL.week) : openMine(t))}
            onStep={step}
            added={added}
            people={people}
          />
          <Lanes
            friends={friends}
            data={data}
            tilt={tilt}
            up={up}
            floorY={floorY}
            top={top}
            nowMs={nowMs + data.offsetMs}
            refresh={refresh}
            onRaise={() => {
              Haptic.zoomOut();
              raise(!up);
            }}
          />
          <Dock
            bottom={height - sceneH}
            training={training}
            up={up}
            canStart={active.session === null}
            onStart={() => void active.start()}
            onReturn={() => goTo(LEVEL.set)}
            onToday={
              Math.abs(focusDay - home) > 0.01
                ? () => {
                    Haptic.click();
                    move(cam, home);
                    if (level.value > 3.2) goTo(LEVEL.week);
                  }
                : null
            }
          />
        </Animated.View>

        {session && (
          <ActiveLayers
            session={session}
            rest={active.rest}
            setRest={active.setRest}
            level={level}
            zone={zone}
            seam={seam}
            width={width}
            height={height}
            sceneH={sceneH}
            insetTop={insets.top}
            goTo={goTo}
          />
        )}

        <View style={[styles.lens, { bottom: insets.bottom + 10 }]}>
          <Lens level={level} min={min} go={go} width={width - 32} />
        </View>
        <View
          pointerEvents="none"
          style={[
            styles.status,
            { height: insets.top, backgroundColor: c.background },
          ]}
        />
      </View>
    </GestureDetector>
  );
}

const STEPS = [
  { name: "earlier", label: "Earlier" },
  { name: "later", label: "Later" },
];
const NO_TOWERS: Tower[] = [];
const NO_PLANS: SpaceData["plans"]["plans"] = [];

/** What the middle of the screen is on, in as few words as it takes. */
function Header({
  focus,
  focusDay,
  today,
  farOut,
  up,
  data,
  mine,
  nowMs,
  top,
  onOpen,
  onStep,
  added,
  people,
}: {
  focus: Tower | null;
  focusDay: number;
  today: number;
  farOut: boolean;
  up: boolean;
  data: SpaceData;
  mine: readonly Tower[];
  nowMs: number;
  top: number;
  onOpen: (t: Tower) => void;
  onStep: (by: -1 | 1) => void;
  added: string | undefined;
  people: boolean;
}) {
  const styles = useStyles();
  const app = useAppStore();
  const router = useRouter();
  const unit = app.weightUnit;
  const ahead = focusDay > today + 0.5;
  const month = useMemo(() => {
    if (!farOut) return null;
    const ms = dayToMs(Math.min(focusDay, today));
    const d = new Date(ms);
    const inMonth = mine.filter((t) => {
      const m = new Date(t.startedMs);
      return (
        !t.live &&
        m.getFullYear() === d.getFullYear() &&
        m.getMonth() === d.getMonth()
      );
    });
    return {
      title: monthTitle(ms),
      n: inMonth.length,
      volumeG: inMonth.reduce((s, t) => s + t.volumeG, 0),
    };
  }, [farOut, focusDay, today, mine]);
  const claps = focus?.claps ?? 0;
  const streak = data.streak.currentStreakWeeks;

  let title: string;
  let sub: string;
  if (up) {
    title = added ? `You + ${added}` : "Everyone";
    sub = "";
  } else if (month) {
    title = month.title;
    sub = [
      countLabel(month.n, "workout"),
      month.volumeG > 0 ? compactVolume(month.volumeG, unit) : null,
    ]
      .filter(Boolean)
      .join("  ");
  } else if (focus) {
    title = focus.live ? "Now" : focus.title || "Workout";
    sub = [
      Math.floor(focus.day) === Math.floor(today)
        ? "Today"
        : shortDateLabel(focus.startedMs, nowMs),
      durationLabel(focus.durationMs),
      volumeLabel(focus.volumeG, unit),
    ]
      .filter(Boolean)
      .join("  ");
  } else if (ahead) {
    title = "Next";
    sub = "";
  } else {
    title = "Today";
    sub =
      mine.length > 0
        ? `${countLabel(data.stats.workoutsLast30Days, "workout")} in 30 days`
        : "";
  }
  return (
    <View style={[styles.header, { top: top + 8 }]} pointerEvents="box-none">
      <Pressable
        // Not disabled without a workout: that would switch off the actions too.
        onPress={focus && !up ? () => onOpen(focus) : undefined}
        accessibilityRole={focus && !up ? "button" : "header"}
        accessibilityActions={up ? [] : STEPS}
        onAccessibilityAction={(e) =>
          onStep(e.nativeEvent.actionName === "earlier" ? -1 : 1)
        }
        accessibilityLabel={[
          title,
          sub,
          claps > 0 ? countLabel(claps, "clap") : "",
        ]
          .filter(Boolean)
          .join(", ")}
        accessibilityLiveRegion="polite"
        style={styles.flex}
      >
        <Text style={styles.title} numberOfLines={1}>
          {title}
        </Text>
        <View style={styles.subRow}>
          {sub ? <Text style={styles.sub}>{sub}</Text> : null}
          {claps > 0 && !up && !farOut ? (
            <View style={styles.claps}>
              <Glyph name="clap" size={18} />
              <Text style={styles.sub}>{claps}</Text>
            </View>
          ) : null}
        </View>
      </Pressable>
      {up ? (
        <View style={styles.headKeys}>
          {people && (
            <GrowKey
              glyph="rank"
              a11y="Leaderboards"
              onPress={() => router.push("/leaderboards")}
            />
          )}
          <GrowKey
            glyph="plus"
            a11y="Add friend"
            onPress={() => router.push("/add-friend")}
          />
        </View>
      ) : (
        <View
          style={styles.streak}
          accessible
          accessibilityLabel={`${countLabel(streak, "week")} in a row. Best ${data.streak.longestStreakWeeks}.`}
        >
          <Text style={styles.streakNumber}>{streak}</Text>
          <View style={[styles.streakBar, streak === 0 && styles.broken]} />
        </View>
      )}
    </View>
  );
}

/** A key whose screen grows out of it. */
export function GrowKey(
  props: Omit<React.ComponentProps<typeof Key>, "style">,
) {
  const ref = useRef<ComponentRef<typeof View>>(null);
  return (
    <View ref={ref} collapsable={false}>
      <Key {...props} onPress={() => growFrom(ref, props.onPress)} />
    </View>
  );
}

/** The thumb row: you, the main thing to do, and the library. */
function Dock({
  bottom,
  training,
  up,
  canStart,
  onStart,
  onReturn,
  onToday,
}: {
  bottom: number;
  training: boolean;
  up: boolean;
  canStart: boolean;
  onStart: () => void;
  onReturn: () => void;
  onToday: (() => void) | null;
}) {
  const styles = useStyles();
  const c = useColors();
  const router = useRouter();
  const { state } = useEngineState();
  const trouble =
    state.status === "blocked"
      ? c.error
      : state.status === "backoff"
        ? c.warn
        : null;
  return (
    <View
      style={[styles.dock, { bottom: bottom + 6 }]}
      pointerEvents="box-none"
    >
      <View>
        <GrowKey
          glyph="person"
          a11y={
            trouble ? "You and settings. Sync is waiting" : "You and settings"
          }
          onPress={() => router.push("/settings")}
        />
        {trouble && <View style={[styles.dot, { backgroundColor: trouble }]} />}
      </View>
      {up ? (
        <View />
      ) : onToday ? (
        <Key
          label="Today"
          onPress={onToday}
          size={64}
          style={{ width: 128 }}
          a11y="Back to today"
        />
      ) : (
        <Key
          glyph={training ? "play" : "plus"}
          tone="ink"
          size={72}
          disabled={!training && !canStart}
          onPress={training ? onReturn : onStart}
          style={{ width: 128 }}
          a11y={training ? "Back to your set" : "Start an empty workout"}
        />
      )}
      <GrowKey
        glyph="search"
        a11y="Exercises"
        onPress={() => router.push("/exercises")}
      />
    </View>
  );
}

const useStyles = themedStyles((c) => ({
  root: { flex: 1, backgroundColor: c.background, overflow: "hidden" },
  fill: { position: "absolute", top: 0, left: 0, right: 0, bottom: 0 },
  flex: { flex: 1 },
  status: { position: "absolute", top: 0, left: 0, right: 0 },
  lens: { position: "absolute", left: 16, right: 16 },
  header: {
    position: "absolute",
    left: 20,
    right: 16,
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 12,
  },
  title: { fontSize: 46, lineHeight: 54, fontWeight: "800" },
  subRow: {
    flexDirection: "row",
    gap: 14,
    alignItems: "center",
    minHeight: 26,
  },
  sub: {
    fontSize: 20,
    fontWeight: "600",
    color: c.muted,
    fontVariant: ["tabular-nums"],
  },
  claps: { flexDirection: "row", gap: 4, alignItems: "center" },
  headKeys: { flexDirection: "row", gap: 8 },
  streak: { alignItems: "center", paddingTop: 2, minWidth: 44 },
  streakNumber: {
    fontSize: 40,
    lineHeight: 42,
    fontWeight: "800",
    fontVariant: ["tabular-nums"],
  },
  streakBar: { height: 5, alignSelf: "stretch", backgroundColor: c.text },
  broken: { backgroundColor: c.secondary },
  dock: {
    position: "absolute",
    left: 16,
    right: 16,
    flexDirection: "row",
    alignItems: "flex-end",
    justifyContent: "space-between",
  },
  dot: {
    position: "absolute",
    top: -4,
    right: -4,
    width: 14,
    height: 14,
    borderWidth: 2,
    borderColor: c.background,
  },
}));
