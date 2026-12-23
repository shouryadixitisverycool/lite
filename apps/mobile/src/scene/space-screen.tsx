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
  useAnimatedStyle,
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
import type { MuscleGroup } from "@/space/muscles";
import { type Joint, useNest } from "@/space/nest";
import { growFrom, setOrigin } from "@/space/origin";
import { Page, Unread } from "@/space/page";
import { PinchContext } from "@/space/pinch";
import { SPRING, useStill } from "@/space/reduce-motion";
import { useBack } from "@/space/use-back";
import { Haptic } from "@/ui/haptic";
import { Text, themedStyles, useColors } from "@/ui/theme";
import { type RestTimer, useRestClock } from "@/workout/rest";
import { useActive } from "@/workout/session";
import { ActiveLayers } from "./active-layers";
import { Lanes } from "./lanes";
import { PlanCards } from "./plan-cards";
import { HangingBlock } from "./satellite";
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
  climbStop,
  heldZoom,
  LEVEL,
  laneAt,
  laneClimb,
  laneGap,
  lanePlace,
  nearestStop,
  pixelsPerDay,
  planDay,
  slabHeight,
  throughDoor,
  towerAt,
  zoomFloor,
} from "./view-model";

/** Live friends' clocks count minutes. */
const CLOCK_MS = 30_000;
/** How far you pull to bring the lanes all the way up. */
const RISE = 300;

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
  const hasSets = (session?.total ?? 0) > 0;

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
  } = useFocusedRead(read, {
    errorTitle: "Couldn't load your training",
    // Logging a set only pushes. The live tower has it already.
    rowsOnly: true,
  });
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
  // Up past the front lanes, when there are more people than fit.
  const climb = useSharedValue(0);
  // The stop the zoom is on its way to, so a second Back counts from there.
  const aim = useRef<number>(training ? LEVEL.set : LEVEL.week);
  const setAim = useCallback((l: number) => {
    aim.current = l;
  }, []);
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

  // Friends' minutes only show from the week out, and only while one of them
  // trains. What they lifted comes with a sync, so the clock reads nothing.
  const [clockMs, setClockMs] = useState(0);
  const someoneOn = (data?.friends ?? []).some(
    (f) => f.overview.activity.kind === "training_now",
  );
  useFocusEffect(
    useCallback(() => {
      if (!someoneOn) return;
      const t = setInterval(() => {
        if (level.value > 2.5 && AppState.currentState === "active")
          setClockMs(Date.now());
      }, CLOCK_MS);
      return () => clearInterval(t);
    }, [someoneOn, level]),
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
    // `here` is for callers that moved the camera in the same breath: on the
    // phone those writes land later than this reads.
    (on: boolean, from = level.value, here?: number) => {
      "worklet";
      const go = (to: number) =>
        still ? withTiming(to, { duration: 0 }) : withSpring(to, SPRING);
      tilt.value = go(on ? 1 : 0);
      if (!on) climb.value = go(0);
      if (on && (here !== undefined || kept.value === null)) {
        const at = here ?? cam.value;
        kept.value = at;
        // Out at a year today is there already.
        const back =
          Math.max(0, width * 0.8 - anchorX(from, width)) /
          pixelsPerDay(from, width);
        cam.value = go(Math.min(at, today - back));
      } else if (!on) {
        const back = here ?? kept.value;
        if (back !== null) cam.value = go(back);
        kept.value = null;
      }
    },
    [still, tilt, climb, kept, cam, level, width, today],
  );
  // A finger zooming in on something that opens as its own page must not see
  // the open workout behind it. Set while it holds, until you do go in there.
  const shut = useSharedValue(0);
  const goTo = useCallback(
    (to: number, here?: number) => {
      // Nothing in it yet means there's no set or lift to stand at.
      const l = hasSets ? to : Math.max(LEVEL.session, to);
      if (l < LEVEL.week) shut.value = 0;
      // Up close there's only you, so nothing may stay raised behind it.
      if (l < LEVEL.week && tilt.value > 0) raise(false, undefined, here);
      aim.current = l;
      move(level, l);
    },
    [move, level, tilt, raise, hasSets, shut],
  );

  // ---- What's in the space ----
  const hidden = useHiddenFriends();
  const all = data?.mine ?? NO_TOWERS;
  const asRead = all.find((t) => t.id === openId);
  const built = session
    ? liveTower(
        session.view,
        session.entries,
        session.volumeG,
        asRead?.claps ?? 0,
      )
    : null;
  // Most of what happens in a set leaves its tower as it was.
  const liveKey = JSON.stringify(built);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `built` is new every render, its contents aren't
  const live = useMemo(() => built, [liveKey]);
  const liveId = live?.id;
  const liveDay = live?.day;
  // The two are kept apart, so a logged set doesn't touch years of history.
  const past = useMemo(
    () => (liveId ? all.filter((t) => t.id !== liveId) : all),
    [all, liveId],
  );
  const mine = useMemo(
    () =>
      live ? [...past, live].sort((a, b) => a.startedMs - b.startedMs) : past,
    [past, live],
  );
  // Where "today" is: on the open workout, else on today's last one, else on
  // the empty tile where the next one will stand.
  const home = useMemo(
    () =>
      liveDay ??
      past.findLast((t) => t.live || Math.floor(t.day) === Math.floor(today))
        ?.day ??
      today,
    [past, liveDay, today],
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
  const ground = useMemo(
    () => [past, ...friends.map((f) => f.towers)],
    [past, friends],
  );
  const runs = useMemo(
    () => weekRuns(past.filter((t) => !t.live).map((t) => t.day)),
    [past],
  );
  const plans = data?.plans.plans ?? NO_PLANS;
  const reach = laneClimb(lanes.length, floorY, top);
  const gap = laneGap(lanes.length, floorY, top);
  useEffect(() => {
    if (climb.value > reach) climb.value = reach;
  }, [climb, reach]);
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
      ...new Set([...past.map((t) => t.day), home]),
      ...plans.map((_, i) => planDay(today, i)),
      planDay(today, plans.length),
    ],
    [past, plans, today, home],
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

  // The open workout grows out of the middle of the screen, so its tower has
  // to be there.
  const dive = useCallback(
    (l: number) => {
      move(cam, home);
      goTo(l, home);
    },
    [move, cam, home, goTo],
  );

  // ---- Arriving ----
  // A new friend's name stays up until you lower the lanes.
  const [greeting, setGreeting] = useState(added);
  const wasUp = useRef(false);
  useEffect(() => {
    if (wasUp.current && !up) setGreeting(undefined);
    wasUp.current = up;
  }, [up]);
  const place = `${at ?? ""}:${n ?? ""}`;
  // biome-ignore lint/correctness/useExhaustiveDependencies: a link moves the camera once
  useEffect(() => {
    if (!at) return;
    setGreeting(added);
    if (at === "set") return training ? dive(LEVEL.set) : undefined;
    goTo(at === "year" ? LEVEL.year : LEVEL.week);
    kept.value = null;
    cam.value = home;
    if (at === "us") return raise(true, LEVEL.week, home);
    move(tilt, 0);
    if (at !== "plans") return;
    onFocus(planDay(today, 0), true);
    move(cam, planDay(today, 0));
  }, [place]);

  // A workout that just opened takes you to it. One that ended lets you out.
  const workoutId = session?.view.id ?? null;
  const known = useRef<Uuid | null | undefined>(undefined);
  const hadSets = useRef(false);
  useEffect(() => {
    if (active.session === undefined) return;
    const before = known.current;
    known.current = workoutId;
    const first = hasSets && !hadSets.current;
    hadSets.current = hasSets;
    if (before === workoutId) {
      // The first exercise went into an empty workout: on to its first set.
      if (first && workoutId !== null) goTo(LEVEL.set);
      // The last one went out of it: there's no set to stand at any more.
      if (workoutId !== null && !hasSets && aim.current < LEVEL.session)
        goTo(LEVEL.session);
      return;
    }
    if (workoutId === null) {
      // Nothing open at launch: stay where the link pointed.
      if (before === undefined) return;
      goTo(LEVEL.week);
      move(cam, home);
      return;
    }
    // Launched by a link to somewhere else: the link wins.
    if (before === undefined && at && at !== "set") return;
    // Already open at launch: just be there. Opened now: dive in.
    const to = hasSets ? LEVEL.set : LEVEL.session;
    if (before === undefined) {
      aim.current = to;
      level.value = to;
      cam.value = home;
    } else dive(to);
    tilt.value = 0;
    climb.value = 0;
    kept.value = null;
  }, [
    active.session,
    workoutId,
    hasSets,
    level,
    cam,
    tilt,
    climb,
    kept,
    home,
    move,
    goTo,
    dive,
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
      // Between two stops, the next one out. Nearly at a year is a year.
      const l = Math.floor(aim.current + 0.25);
      if (l >= LEVEL.year) return false;
      goTo(l + 1);
      return true;
    }, [tilt, raise, goTo]),
  );

  // ---- Opening a workout from its tower ----
  const towerRect = useCallback(
    (t: Tower, lane: number) => {
      const p = lanePlace(
        lane,
        lanes.length,
        tilt.value,
        floorY,
        top,
        climb.value,
      );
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
    [lanes.length, tilt, climb, floorY, top, level, width, cam, slab],
  );
  const openMine = useCallback(
    (t: Tower) => {
      if (t.live) return dive(LEVEL.set);
      Haptic.zoomIn();
      setOrigin(towerRect(t, 0));
      router.push({ pathname: "/history/[id]", params: { id: t.id } });
    },
    [dive, router, towerRect],
  );
  // Close to a week, going in means going into whatever the camera is on: a
  // past workout, a plan, the place for a new one, or the workout that's open.
  // With everyone up nothing is picked out, so in is back to you.
  const door = up || !focus?.live;
  const inside = training && (zone < LEVEL.week || up || !!focus?.live);
  const plan = plans.find((_, i) => planDay(today, i) === focusDay);
  const fresh = focusDay === planDay(today, plans.length);
  const enter = useCallback(() => {
    if (inside) return dive(LEVEL.session);
    goTo(LEVEL.week);
    if (up) return raise(false);
    if (focus) return openMine(focus);
    if (!plan && !fresh) return;
    Haptic.zoomIn();
    const h = plan ? plan.sets * slab : 120;
    setOrigin({ x: width / 2 - 38, y: floorY - h, w: 76, h });
    router.push({
      pathname: "/routines/edit",
      params: plan ? { id: plan.id } : {},
    });
  }, [
    inside,
    dive,
    goTo,
    up,
    raise,
    focus,
    openMine,
    plan,
    fresh,
    slab,
    width,
    floorY,
    router,
  ]);
  const go = useCallback(
    (l: number) => {
      if (l >= LEVEL.week) return goTo(l);
      if (!inside) return enter();
      if (zone < LEVEL.week) return goTo(l);
      dive(l);
    },
    [goTo, inside, enter, zone, dive],
  );

  const tapAt = useCallback(
    (x: number, y: number) => {
      const ppd = pixelsPerDay(level.value, width);
      const lane =
        tilt.value > 0.5
          ? laneAt(y, lanes.length, floorY, top, climb.value)
          : 0;
      if (lane < 0) return;
      const p = lanePlace(
        lane,
        lanes.length,
        tilt.value,
        floorY,
        top,
        climb.value,
      );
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
      climb,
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
  // In a browser the finger that ends a drag also clicks.
  const dragged = useRef(false);
  const onDrag = useCallback(() => {
    dragged.current = true;
  }, []);
  const pan = useMemo(
    () =>
      Gesture.Pan()
        .maxPointers(1)
        .minDistance(8)
        .enabled(timelineOn)
        .onStart(() => {
          axis.value = "";
          runOnJS(onDrag)();
        })
        .onUpdate((e) => {
          if (axis.value === "") {
            // Both are still zero when the pan starts, so wait to see where it goes.
            if (Math.hypot(e.translationX, e.translationY) < 3) return;
            axis.value =
              Math.abs(e.translationX) >= Math.abs(e.translationY) ? "x" : "y";
            from.value =
              axis.value === "x" ? cam.value : tilt.value * RISE + climb.value;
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
          } else {
            // One long pull: the lanes come up, then you climb past them.
            const v = from.value + e.translationY;
            tilt.value = Math.min(
              reach > 0 ? 1 : 1.08,
              Math.max(-0.05, v / RISE),
            );
            const over = Math.max(0, v - RISE);
            climb.value =
              reach === 0
                ? 0
                : over > reach
                  ? reach + (over - reach) * 0.3
                  : over;
          }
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
            if (climb.value > 0) {
              climb.value = withSpring(
                climbStop(climb.value + e.velocityY * 0.2, reach, gap),
                SPRING,
              );
              return;
            }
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
      climb,
      reach,
      gap,
      onDrag,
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
  // The set and the lift are only ever the open workout's.
  const min = inside
    ? hasSets
      ? LEVEL.set
      : LEVEL.session
    : !up && (focus || plan || fresh)
      ? LEVEL.session
      : LEVEL.week;
  const js = useRef({ go, enter });
  js.current = { go, enter };
  const settle = useCallback((l: number) => js.current.go(l), []);
  const goIn = useCallback(() => js.current.enter(), []);
  const wanted = useSharedValue(0);
  const pinching = useSharedValue(false);
  const onHold = useCallback(
    (from: number) => {
      "worklet";
      shut.value = zoomFloor(from, door) > 0 ? 1 : 0;
    },
    [shut, door],
  );
  const pinch = useMemo(
    () =>
      Gesture.Pinch()
        .onStart(() => {
          pinching.value = true;
          from.value = level.value;
          onHold(from.value);
          runOnJS(onDrag)();
        })
        .onUpdate((e) => {
          const l = from.value - Math.log2(Math.max(0.05, e.scale)) * 1.15;
          wanted.value = l;
          // Only the open workout has something nearer than a week. Anything
          // else opens when you let go.
          level.value = heldZoom(l, from.value, door, 0, 4.6);
        })
        .onEnd((e) => {
          const l = wanted.value - e.velocity * 0.12;
          const way = throughDoor(l, from.value, door);
          if (way === "in") return runOnJS(goIn)();
          if (way === "week") return runOnJS(settle)(LEVEL.week);
          // Between a week and a year every scale is useful, so it stays put.
          if (l > 3.2 && l < 4.6) {
            level.value = withSpring(l, SPRING);
            runOnJS(setAim)(l);
            return;
          }
          runOnJS(settle)(Math.min(4.6, Math.max(0, Math.round(l))));
        })
        .onFinalize(() => {
          pinching.value = false;
        }),
    [from, level, settle, goIn, door, wanted, pinching, setAim, onDrag, onHold],
  );
  const hands = useMemo(() => Gesture.Simultaneous(pinch, pan), [pinch, pan]);
  const space = useMemo(() => ({ pinch, pinching }), [pinch, pinching]);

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
  const shutStyle = useAnimatedStyle(() => ({ opacity: 1 - shut.value }));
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
            lanes={ground}
            live={live}
            plans={plans}
            runs={runs}
            slab={slab}
            today={today}
            home={home}
            cam={cam}
            level={level}
            tilt={tilt}
            climb={climb}
            width={width}
            height={height}
            floorY={floorY}
            top={top}
          />
          {/* Over the drawing, under everything you can press. A tap gesture
              around it all would take those presses away on Android. */}
          <Pressable
            style={styles.fill}
            onPressIn={() => {
              dragged.current = false;
            }}
            onPress={(e) => {
              if (!dragged.current)
                tapAt(e.nativeEvent.pageX, e.nativeEvent.pageY);
            }}
            accessible={false}
            focusable={false}
            aria-hidden
            importantForAccessibility="no"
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
            added={greeting}
            people={people}
          />
          <Lanes
            friends={friends}
            data={data}
            tilt={tilt}
            climb={climb}
            onClimb={() => {
              Haptic.zoomOut();
              const page = Math.floor((floorY - top) / gap) * gap;
              move(
                climb,
                climb.value > reach - 1
                  ? 0
                  : Math.min(reach, climb.value + page),
              );
            }}
            up={up}
            floorY={floorY}
            top={top}
            nowMs={Math.max(nowMs, clockMs) + data.offsetMs}
            refresh={refresh}
            onRaise={() => {
              Haptic.zoomOut();
              raise(!up);
            }}
          />
          <Dock
            bottom={height - sceneH}
            training={training}
            rest={active.rest}
            group={session?.current?.entry.group ?? "other"}
            up={up}
            canStart={active.session === null}
            onStart={() => void active.start()}
            onReturn={() => dive(LEVEL.set)}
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
          <PinchContext.Provider value={space}>
            <Animated.View
              style={[styles.fill, shutStyle]}
              pointerEvents="box-none"
            >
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
            </Animated.View>
          </PinchContext.Provider>
        )}

        <View style={[styles.lens, { bottom: insets.bottom + 10 }]}>
          <Lens
            level={level}
            min={min}
            door={door}
            go={go}
            enter={enter}
            onHold={onHold}
            width={width - 32}
          />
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
  rest,
  group,
  up,
  canStart,
  onStart,
  onReturn,
  onToday,
}: {
  bottom: number;
  training: boolean;
  rest: RestTimer | null;
  group: MuscleGroup;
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
      {up && !training ? (
        <View />
      ) : (
        <View style={styles.middle}>
          {onToday && !up && (
            <Key
              label="Today"
              onPress={onToday}
              size={training ? 56 : 64}
              style={training ? undefined : { width: 128 }}
              a11y="Back to today"
            />
          )}
          {training ? (
            <Return
              rest={rest}
              group={group}
              small={onToday !== null}
              onPress={onReturn}
            />
          ) : (
            !onToday && (
              <Key
                glyph="plus"
                tone="ink"
                size={72}
                disabled={!canStart}
                onPress={onStart}
                style={{ width: 128 }}
                a11y="Start an empty workout"
              />
            )
          )}
        </View>
      )}
      <GrowKey
        glyph="search"
        a11y="Exercises"
        onPress={() => router.push("/exercises")}
      />
    </View>
  );
}

/** One move back into your set from anywhere out here, with the rest still counting on it. */
function Return({
  rest,
  group,
  small,
  onPress,
}: {
  rest: RestTimer | null;
  group: MuscleGroup;
  small: boolean;
  onPress: () => void;
}) {
  const styles = useStyles();
  const clock = useRestClock(rest);
  return (
    <Key
      size={small ? 56 : 72}
      onPress={onPress}
      style={{ width: small ? 112 : 128 }}
      a11y={`Back to your set${clock ? `, rest ${clock.label}` : ""}`}
    >
      <HangingBlock
        group={group}
        left={clock ? clock.left : null}
        size={small ? 30 : 38}
      />
      {clock && (
        <Text style={styles.clock} maxFontSizeMultiplier={1}>
          {clock.label}
        </Text>
      )}
    </Key>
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
  middle: { flexDirection: "row", alignItems: "flex-end", gap: 10 },
  clock: {
    fontSize: 24,
    fontWeight: "800",
    fontVariant: ["tabular-nums"],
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
