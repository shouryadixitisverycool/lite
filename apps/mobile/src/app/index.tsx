import {
  type FriendOverview,
  readRecentFriendActivity,
  resolveExercise,
  resolveExerciseName,
  type SqlDatabase,
  type Uuid,
} from "@lite/core";
import {
  type Href,
  useFocusEffect,
  useLocalSearchParams,
  useRouter,
} from "expo-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import { type Crew, useCrew } from "@/crew/crew-store";
import { Rise } from "@/crew/floor";
import { heatOf, readMuscles, warmest } from "@/crew/heat";
import { meeting, slap } from "@/crew/meet";
import { Head } from "@/crew/mini";
import { Place } from "@/crew/place";
import { useRest } from "@/crew/rest";
import { BodyRow } from "@/crew/rows";
import {
  markReactionsAnswered,
  markReactionsSeen,
  reactionsAnswered,
  reactionsSeenAt,
} from "@/crew/seen";
import { sent, useWorkout } from "@/crew/workout-store";
import { useAppStore } from "@/data/app-store";
import { writeLocal } from "@/data/write";
import { useToggleReaction } from "@/friends/actions";
import {
  dayLetters,
  durationLabel,
  elapsedLabel,
  setValueLabel,
  whenLabel,
} from "@/friends/logic";
import { countLabel, volumeLabel } from "@/friends/stats";
import { useFocusedRead } from "@/friends/use-focused-read";
import { notify } from "@/settings/confirm";
import { useEngineState } from "@/settings/hooks";
import type { CameraSpec, FigureSpec } from "@/stage/engine";
import { moveFor, moveOf } from "@/stage/moves";
import { BodyTouch, Follow } from "@/stage/stage";
import { useBack } from "@/ui/back";
import { Haptic } from "@/ui/haptic";
import { Icon } from "@/ui/icon";
import { Bar, Key, Press, T, useRoom } from "@/ui/kit";

/** Where friends stand, nearest first, each row in the gaps of the one before. You are in front. */
const SPOTS: readonly (readonly [number, number])[] = [
  [-1.02, -0.2],
  [1.02, -0.2],
  [-0.52, -1.6],
  [0.56, -1.7],
  [1.62, -1.9],
  [-1.6, -1.9],
  [0, -3],
  [1.08, -3.2],
  [-1.08, -3.2],
  [2.1, -3.5],
  [-2.1, -3.5],
  [0.54, -4.6],
];
const MINE: readonly [number, number] = [0, 0.75];
/** Where the nth person stands. Past the hand-placed spots the crowd goes on in rows. */
const placeOf = (n: number): readonly [number, number] =>
  SPOTS[n] ?? [
    (((n - SPOTS.length) % 4) - 1.5) * 1.08,
    -5.8 - Math.floor((n - SPOTS.length) / 4) * 1.2,
  ];
/** How long you stand together after walking up, hands meeting included. */
const MEET_MS = 1900;
const EMPTY = "empty-spot";
const ACTIVITY_DAYS = 14;

/** A friend's newest record you haven't answered yet, from what the friends read already shows. */
function openRecord(f: FriendOverview, selfId: Uuid) {
  const live =
    f.activity.kind === "training_now" ? f.activity.workout.id : null;
  const from =
    live && f.livePrSets.length > 0
      ? { workoutId: live, sets: f.livePrSets }
      : f.lastWorkout
        ? { workoutId: f.lastWorkout.workout.id, sets: f.lastWorkout.prSets }
        : null;
  const pr = from?.sets.findLast(
    (p) => !p.reactions.some((r) => r.ownerId === selfId),
  );
  return from && pr ? { ...pr, workoutId: from.workoutId } : null;
}

/**
 * The crew: everyone in one place, wearing their week. Swipe to walk from one
 * person to the next, touch someone to go to them, touch the empty spot to
 * bring someone in.
 */
export default function CrewScreen() {
  const app = useAppStore();
  const router = useRouter();
  const crew = useCrew();
  const { view, refresh: refreshWorkout } = useWorkout();
  const rest = useRest();
  const { added } = useLocalSearchParams<{ added?: string }>();
  const [near, setNear] = useState<string | null>(null);
  const [meet, setMeet] = useState<string | null>(null);
  const selfId = app.ownerId;
  // Hands meet, then both of you go back to what you were doing.
  useEffect(() => {
    if (meet === null) return;
    const off = slap(selfId, meet, 650);
    const t = setTimeout(() => setMeet(null), MEET_MS);
    return () => {
      off();
      clearTimeout(t);
    };
  }, [meet, selfId]);
  useFocusEffect(useCallback(() => () => setMeet(null), []));
  /** When you last answered each friend, while other hands are still up. */
  const [answered, setAnswered] = useState<ReadonlyMap<string, number>>(
    new Map(),
  );
  const [seenAt, setSeenAt] = useState(Number.POSITIVE_INFINITY);
  useEffect(() => {
    void reactionsAnswered().then(setAnswered, () => {});
    void reactionsSeenAt().then(setSeenAt, () => setSeenAt(0));
  }, []);

  // Opening the app mid-workout goes straight back to it. Once: after that, being here is a choice.
  useFocusEffect(
    useCallback(() => {
      if (view === undefined || sent.toWorkout) return;
      sent.toWorkout = true;
      if (view) router.push("/workout" as Href);
    }, [view, router]),
  );

  const { me, friends, personOf } = crew;
  const people = useMemo(
    () => [
      ...friends.filter((f) => f.activity.kind === "training_now"),
      ...friends.filter((f) => f.activity.kind !== "training_now"),
    ],
    [friends],
  );
  /** Friends whose hand is up because they reacted to you since you last looked. */
  const hands = useMemo(
    () =>
      new Set(
        crew.reactions
          .filter(
            (r) =>
              Date.parse(r.updatedAt ?? "") >
              Math.max(seenAt, answered.get(r.reactorId) ?? 0),
          )
          .map((r) => r.reactorId),
      ),
    [answered, crew.reactions, seenAt],
  );
  const order = useMemo(
    () => [me.id, ...people.map((f) => f.owner.userId), EMPTY],
    [me.id, people],
  );
  const at = near !== null && order.includes(near) ? near : null;
  const nearFriend = people.find((f) => f.owner.userId === at) ?? null;

  const myLift = view
    ? resolveExercise(
        view.entries.find((e) => e.sets.some((s) => s.completedAt === null))
          ?.exerciseId ??
          view.entries.at(-1)?.exerciseId ??
          "",
      )
    : null;
  const figures = useMemo<FigureSpec[]>(() => {
    const spotOf = (id: string) =>
      id === me.id ? MINE : placeOf(order.indexOf(id) - 1);
    const out: FigureSpec[] = [];
    if (meet !== null && order.includes(meet)) {
      const pair = meeting(
        { person: me, heat: crew.heatOf(me.id) },
        { person: personOf(meet), heat: crew.heatOf(meet) },
        spotOf(meet),
        spotOf(meet)[0] < MINE[0] ? "right" : "left",
      );
      out.push(...pair);
    } else {
      const mine = view ? moveFor(myLift) : "idle";
      out.push({
        id: me.id,
        person: me,
        at: MINE,
        heat: crew.heatOf(me.id),
        move: rest ? "rest" : mine,
        yaw: view && !rest ? moveOf(mine).yaw : 0,
        motion: view && !rest ? "reps" : "still",
        ring: rest
          ? { progress: rest.left, tone: "heat" }
          : view
            ? { progress: 1, tone: "heat", pulse: true }
            : null,
      });
    }
    for (const f of people) {
      const id = f.owner.userId;
      if (id === meet) continue;
      const live = f.activity.kind === "training_now" ? f.activity : null;
      const exercise = live?.currentExerciseId
        ? resolveExercise(live.currentExerciseId)
        : null;
      const [x, z] = spotOf(id);
      const move = live
        ? moveFor(exercise)
        : hands.has(id)
          ? "offer"
          : openRecord(f, app.ownerId)
            ? "cheer"
            : "idle";
      out.push({
        id,
        person: personOf(id),
        at: [x, z],
        heat: crew.heatOf(id),
        move,
        // Everyone is turned a little toward you.
        yaw: live ? moveOf(move).yaw : -x * 0.22,
        motion: live && exercise ? "reps" : "still",
        hold: move === "cheer" ? 0 : undefined,
        ring: live ? { progress: 1, tone: "heat", pulse: true } : null,
      } as FigureSpec);
    }
    const [x, z] = spotOf(EMPTY);
    out.push({
      id: EMPTY,
      person: me,
      at: [x, z],
      ghost: true,
      move: "offer",
      yaw: -x * 0.22,
    });
    const host = out.find((f) => f.id === at);
    if (!host) return out;
    // Whoever is in the way steps aside. People further back stay put, except
    // behind two people meeting, where only their hands should catch the eye.
    const met = meet === at;
    const [cx, cz] = met ? spotOf(host.id) : host.at;
    const clear = met ? 1.9 : 1.35;
    return out.map((f) => {
      const dx = f.at[0] - cx;
      if (f === host || (f.id === me.id && met)) return f;
      if ((!met && f.at[1] < cz - 0.3) || Math.abs(dx) >= clear) return f;
      return { ...f, at: [cx + (dx < 0 ? -clear : clear), f.at[1]] as const };
    });
  }, [
    app.ownerId,
    at,
    crew.heatOf,
    hands,
    me,
    meet,
    myLift,
    order,
    people,
    personOf,
    rest,
    view,
  ]);

  /** A dotted way from you to everyone with something to high five. */
  const trails = useMemo(
    () =>
      at === null
        ? people
            .filter(
              (f) => hands.has(f.owner.userId) || openRecord(f, app.ownerId),
            )
            .map((f) => [me.id, f.owner.userId] as const)
        : [],
    [app.ownerId, at, hands, me.id, people],
  );

  const camera = useMemo<CameraSpec>(() => {
    if (at === null) {
      const used = SPOTS.slice(0, Math.min(order.length - 1, SPOTS.length));
      const deep = Math.min(...used.map(([, z]) => z));
      const xs = [MINE[0], ...used.map(([x]) => x)];
      const [west, east] = [Math.min(...xs), Math.max(...xs)];
      const middle = (MINE[1] + deep) / 2;
      return {
        at: [(west + east) / 2, 0.82, middle],
        height: 2.3 + (MINE[1] - deep) * 0.42,
        width: east - west + 1.35,
        pitch: used.length < 2 ? 0.2 : 0.36,
      };
    }
    const f = figures.find((x) => x.id === at);
    const [x, z] =
      meet === at ? placeOf(order.indexOf(at) - 1) : (f?.at ?? MINE);
    const tall = moveOf(f?.move ?? "idle").tall ?? 1.86;
    return {
      at: [x, Math.max(0.85, tall / 2), z],
      height: Math.max(2.15, tall + 0.35),
      width: meet === at ? 2.1 : 1.5,
      pitch: 0.14,
    };
  }, [at, figures, meet, order]);

  const go = useCallback((id: string | null) => {
    setMeet(null);
    setNear(id);
    Haptic.arrive();
  }, []);
  /** Walking up to someone with a hand up is answering it. */
  const visit = useCallback(
    (id: string) => {
      go(id);
      if (!hands.has(id)) return;
      setMeet(id);
      const newest = Math.max(
        ...crew.reactions.map((r) => Date.parse(r.updatedAt ?? "") || 0),
      );
      // Only this friend's hand goes down; others keep theirs up until you get to them.
      const next = new Map(answered).set(id, newest);
      setAnswered(next);
      void markReactionsAnswered(next).catch(() => {});
      if (hands.size === 1) {
        setSeenAt(newest);
        void markReactionsSeen(newest).catch(() => {});
      }
    },
    [answered, crew.reactions, go, hands],
  );
  const react = useToggleReaction(crew.refresh);
  /** You were walked over to someone by hand. If they set a record, that's a high five. */
  const bring = useCallback(
    (id: string) => {
      visit(id);
      const f = people.find((p) => p.owner.userId === id);
      const record = f && openRecord(f, app.ownerId);
      if (!record) return;
      setMeet(id);
      react({
        targetOwnerId: id,
        workoutId: record.workoutId,
        setId: record.set.id,
      });
    },
    [app.ownerId, people, react, visit],
  );
  const step = useCallback(
    (d: -1 | 1) => {
      const i = at === null ? (d === 1 ? 0 : order.length) : order.indexOf(at);
      const next = order[(i + d + order.length) % order.length];
      if (next) visit(next);
    },
    [at, order, visit],
  );
  // Back steps away from a person before it leaves the app.
  useBack(at !== null, () => {
    setMeet(null);
    setNear(null);
  });

  const open = useCallback(
    (id: string) => {
      Haptic.arrive();
      if (id === EMPTY) router.push("/add-friend");
      else if (id === me.id) router.push((view ? "/workout" : "/you") as Href);
      else {
        const f = people.find((p) => p.owner.userId === id);
        if (f?.activity.kind === "training_now")
          router.push({
            pathname: "/friend-workout/[id]",
            params: { id: f.activity.workout.id },
          });
        else
          router.push({ pathname: "/friend/[userId]", params: { userId: id } });
      }
    },
    [me.id, people, router, view],
  );

  const starting = useRef(false);
  const start = () => {
    if (view) return router.push("/workout" as Href);
    // A second tap before the re-read must not start a second write.
    if (starting.current) return;
    starting.current = true;
    void writeLocal(app, (tx) =>
      app.actions.startWorkout(
        tx,
        app.ownerId,
        app.newId(),
        new Date().toISOString(),
      ),
    )
      .then(refreshWorkout)
      .then(() => router.push("/workout" as Href))
      .catch((e: unknown) => notify("Couldn't start workout", String(e)))
      .finally(() => {
        starting.current = false;
      });
  };

  const names = { ...crew.overview?.customExerciseNames };
  const nameOf = (id: Uuid) => resolveExerciseName(id, names) ?? undefined;
  const labelFor = (id: string): string => {
    if (id === EMPTY) return "Empty spot. Add a friend";
    const warm = warmest(crew.heatOf(id)).join(", ").replaceAll("_", " ");
    const f = people.find((p) => p.owner.userId === id);
    const who = f ? f.owner.displayName : "You";
    const live = f?.activity.kind === "training_now" ? f.activity : null;
    return [
      who,
      live
        ? `training now, ${nameOf(live.currentExerciseId ?? "") ?? "just started"}, ${countLabel(live.completedSetCount, "set")}`
        : null,
      hands.has(id) ? "hand up for a high five" : null,
      f && openRecord(f, app.ownerId) ? "new record" : null,
      warm ? `warm: ${warm}` : "rested",
    ]
      .filter(Boolean)
      .join(", ");
  };

  return (
    <Place
      person={at === null || at === EMPTY ? null : personOf(at)}
      figures={figures}
      camera={camera}
      open={0.6}
      trails={trails}
      floor={
        at === null
          ? {
              radius: Math.max(2.5, 1.5 + order.length * 0.36),
              at: [0, camera.at[2]],
            }
          : { radius: 1.15, at: [camera.at[0], camera.at[2]] }
      }
      back={at !== null}
      onBack={() => go(null)}
      top={<TopKeys />}
      over={
        <>
          {at === null &&
            people.map((f) => (
              <Follow
                key={f.owner.userId}
                id={f.owner.userId}
                point="head"
                dy={-40}
                width={132}
              >
                <Name
                  friend={f}
                  hand={hands.has(f.owner.userId)}
                  record={openRecord(f, app.ownerId) !== null}
                />
              </Follow>
            ))}
          {at === null && (
            <Follow id={EMPTY} point="head" dy={-30} width={60}>
              <Plus />
            </Follow>
          )}
        </>
      }
      touch={
        <BodyTouch
          id={null}
          style={styles.fill}
          onPerson={(id) => (id === at || id === EMPTY ? open(id) : visit(id))}
          onSwipe={(d) => step(d === -1 ? 1 : -1)}
          {...(at === null && { carry: me.id, onCarry: bring })}
          onStep={step}
          label={
            at === null
              ? `Your crew. ${order.map(labelFor).join(". ")}`
              : labelFor(at)
          }
          valueText={
            at === null
              ? "Everyone"
              : (nearFriend?.owner.displayName ??
                (at === me.id ? "You" : "Empty spot"))
          }
        />
      }
    >
      <Heads
        order={order}
        at={at}
        crew={crew}
        onPress={(id) => (id === at ? open(id) : visit(id))}
        labelFor={labelFor}
      />
      <Rise key={at ?? "crew"}>
        {nearFriend ? (
          <Near
            friend={nearFriend}
            crew={crew}
            nameOf={nameOf}
            react={react}
            onOpen={() => open(nearFriend.owner.userId)}
            onFive={() => {
              setMeet(nearFriend.owner.userId);
            }}
          />
        ) : at === EMPTY ? (
          <Bar
            icon="plus"
            label="Add a friend"
            onPress={() => router.push("/add-friend")}
          />
        ) : (
          <>
            {at === me.id && <Self crew={crew} onOpen={() => open(me.id)} />}
            <View style={styles.go}>
              <Key
                icon="plans"
                label="Routines"
                size={60}
                onPress={() => router.push("/routines")}
              />
              <View style={styles.fill}>
                <Bar
                  icon="lift"
                  label={rest ? rest.label : view ? "Back" : "Start"}
                  spoken={view ? "Back to your workout" : "Start a workout"}
                  haptic="confirm"
                  onPress={start}
                />
              </View>
              <Key
                icon="podium"
                label="Leaderboards"
                size={60}
                onPress={() => router.push("/leaderboards")}
              />
            </View>
          </>
        )}
        {added && at === null ? (
          <Press
            label={`You and ${added} are friends now. Dismiss`}
            onPress={() => router.setParams({ added: undefined })}
            style={styles.go}
          >
            <Icon name="five" color="#FF5A2B" size={28} />
            <T as="title">{added}</T>
          </Press>
        ) : null}
        {(at === null || at === me.id) && (
          <Week crew={crew} people={at === null ? people : NOBODY} />
        )}
        {at === null && people.length > 0 && <Lately crew={crew} />}
      </Rise>
    </Place>
  );
}

function TopKeys() {
  const router = useRouter();
  const { state } = useEngineState();
  const stuck = state.status === "backoff" || state.block !== null;
  return (
    <>
      {stuck && (
        <Key
          icon="offline"
          label="Can't reach the server. Everything is saved on this phone. Open sync settings"
          onPress={() => router.push("/settings")}
        />
      )}
      <Key
        icon="gear"
        label="Settings"
        onPress={() => router.push("/settings")}
      />
    </>
  );
}

function Plus() {
  const room = useRoom();
  return <Icon name="plus" color={room.ink} size={26} weight={3} />;
}

function Name({
  friend,
  hand,
  record,
}: {
  friend: FriendOverview;
  hand: boolean;
  record: boolean;
}) {
  const room = useRoom();
  const live = friend.activity.kind === "training_now" ? friend.activity : null;
  return (
    <View style={styles.name}>
      <View style={styles.nameRow}>
        {hand ? (
          <Icon name="five" size={18} color={room.heatInk} />
        ) : record ? (
          <Icon name="peak" size={17} color={room.heatInk} />
        ) : null}
        <T as="num" numberOfLines={1} style={{ fontSize: 16, lineHeight: 19 }}>
          {friend.owner.displayName}
        </T>
      </View>
      {/* Which lift it is shows in how they move. The name is one touch away. */}
      {live && (
        <View style={styles.nameRow}>
          <Icon name="lift" size={17} color={room.heatInk} />
          <T as="num" tone="heat" style={{ fontSize: 15, lineHeight: 18 }}>
            {live.completedSetCount}
          </T>
        </View>
      )}
    </View>
  );
}

/** "Barbell Bench Press - Medium Grip" over a head: "Bench Press". */
export function short(name: string | undefined): string {
  return (name ?? "")
    .replace(/ - .*$/, "")
    .replace(
      /^(Barbell|Dumbbell|Cable|Machine|Standing|Seated) (?=\S+ ?\S*)/,
      "",
    )
    .slice(0, 20);
}

/** Everyone's head in a line: who comes next when you swipe, and a tap to jump. */
function Heads({
  order,
  at,
  crew,
  onPress,
  labelFor,
}: {
  order: string[];
  at: string | null;
  crew: Crew;
  onPress: (id: string) => void;
  labelFor: (id: string) => string;
}) {
  const room = useRoom();
  return (
    <View style={styles.heads}>
      {order.map((id) => {
        const on = at === id;
        return (
          <Pressable
            key={id}
            onPress={() => onPress(id)}
            hitSlop={2}
            style={styles.headCell}
            accessibilityRole="button"
            accessibilityLabel={labelFor(id)}
            accessibilityHint={
              id === EMPTY
                ? undefined
                : on
                  ? "Opens the page"
                  : "Steps up close"
            }
            accessibilityState={{ selected: on }}
          >
            {id === EMPTY ? (
              <Icon
                name="plus"
                size={on ? 26 : 18}
                color={on ? room.ink : room.soft}
                weight={3}
              />
            ) : (
              <Head person={crew.personOf(id)} size={on ? 34 : 24} />
            )}
            <View
              style={[
                styles.headDot,
                { backgroundColor: on ? room.ink : "transparent" },
              ]}
            />
          </Pressable>
        );
      })}
    </View>
  );
}

/** Someone up close: their name, what they're doing or last did, and their hand. */
function Near({
  friend,
  crew,
  nameOf,
  react,
  onOpen,
  onFive,
}: {
  friend: FriendOverview;
  crew: Crew;
  nameOf: (id: Uuid) => string | undefined;
  /** The screen's own, so a high five given by walking over can't be taken back by a quick tap here. */
  react: ReturnType<typeof useToggleReaction>;
  onOpen: () => void;
  onFive: () => void;
}) {
  const app = useAppStore();
  const router = useRouter();
  const live = friend.activity.kind === "training_now" ? friend.activity : null;
  const last = friend.lastWorkout;
  const record = openRecord(friend, app.ownerId);
  const theirs = crew.reactions.find(
    (r) => r.reactorId === friend.owner.userId,
  );
  const status = live
    ? [
        live.currentExerciseId ? nameOf(live.currentExerciseId) : null,
        countLabel(live.completedSetCount, "set"),
        elapsedLabel(Date.parse(live.workout.startedAt), crew.nowMs),
      ]
    : last
      ? [
          last.workout.title.trim() || "Workout",
          whenLabel(Date.parse(last.workout.startedAt), crew.nowMs),
          durationLabel(last.durationMs),
        ]
      : [];
  return (
    <View style={{ gap: 14 }}>
      <View>
        <T as="big" numberOfLines={1} accessibilityRole="header">
          {friend.owner.displayName}
        </T>
        <T as="small" tone={live ? "heat" : "soft"} numberOfLines={1}>
          {status.filter(Boolean).join("  ")}
        </T>
      </View>
      {record ? (
        <Bar
          tone="pad"
          icon="five"
          label={[
            short(record.exerciseId ? nameOf(record.exerciseId) : ""),
            setValueLabel(record.set, app.weightUnit),
          ]
            .filter(Boolean)
            .join(" ")}
          spoken={`High five ${friend.owner.displayName} for a record: ${record.exerciseId ? nameOf(record.exerciseId) : ""} ${setValueLabel(record.set, app.weightUnit)}`}
          haptic={null}
          onPress={() => {
            react({
              targetOwnerId: friend.owner.userId,
              workoutId: record.workoutId,
              setId: record.set.id,
            });
            onFive();
          }}
        />
      ) : theirs ? (
        <Press
          label={`${friend.owner.displayName} high-fived your ${theirs.exerciseName ?? "set"}. Open it`}
          onPress={() =>
            router.push({
              pathname: "/history/[id]",
              params: { id: theirs.workoutId },
            })
          }
          style={styles.theirs}
        >
          <Icon name="five" color="#FF5A2B" size={24} />
          <T as="num" numberOfLines={1} style={{ flex: 1 }}>
            {short(theirs.exerciseName ?? "")}{" "}
            {setValueLabel(
              {
                weightG: theirs.weightG,
                reps: theirs.reps,
                durationS: null,
                distanceM: null,
              },
              app.weightUnit,
            )}
          </T>
        </Press>
      ) : null}
      <View style={styles.go}>
        <Key
          icon="two"
          label={`Compare with ${friend.owner.displayName}`}
          size={60}
          onPress={() =>
            router.push({
              pathname: "/compare/[userId]",
              params: { userId: friend.owner.userId },
            })
          }
        />
        <View style={styles.fill}>
          <Bar
            icon={live ? "lift" : "person"}
            label={live ? "Watch" : "Visit"}
            spoken={
              live
                ? `Watch ${friend.owner.displayName} train`
                : `${friend.owner.displayName}'s page`
            }
            onPress={onOpen}
          />
        </View>
        {live && (
          <Key
            icon="person"
            label={`${friend.owner.displayName}'s page`}
            size={60}
            onPress={() =>
              router.push({
                pathname: "/friend/[userId]",
                params: { userId: friend.owner.userId },
              })
            }
          />
        )}
      </View>
    </View>
  );
}

/** You, up close: what you did last, and the way to your page. */
function Self({ crew, onOpen }: { crew: Crew; onOpen: () => void }) {
  const app = useAppStore();
  const room = useRoom();
  const read = useCallback(
    (db: SqlDatabase) =>
      db.all<{ title: string; at: number }>(
        "SELECT title, started_at_ms AS at FROM workouts WHERE owner_id = ? AND finished_at IS NOT NULL ORDER BY started_at_ms DESC LIMIT 1",
        [app.ownerId],
      ),
    [app.ownerId],
  );
  const { data } = useFocusedRead(read, {
    errorTitle: "Couldn't load your last workout",
  });
  const last = data?.[0];
  const did = last
    ? [last.title.trim() || "Workout", whenLabel(Number(last.at), crew.nowMs)]
        .filter(Boolean)
        .join("  ")
    : null;
  return (
    <Press
      label={["Your page", did].filter(Boolean).join(". ")}
      onPress={onOpen}
      style={styles.self}
    >
      <View style={styles.fill}>
        <T as="big">You</T>
        {did && (
          <T as="small" tone="soft" numberOfLines={1}>
            {did}
          </T>
        )}
      </View>
      <Icon name="next" color={room.ink} size={26} />
    </Press>
  );
}

const NOBODY: readonly FriendOverview[] = [];

/** Who trained on which day: their heads, stacked on it. Today is last. */
function Week({
  crew,
  people,
}: {
  crew: Crew;
  people: readonly FriendOverview[];
}) {
  const app = useAppStore();
  const room = useRoom();
  const bounds = crew.overview?.dayBoundariesMs ?? [];
  const read = useCallback(
    (db: SqlDatabase) =>
      db.all<{ at: number }>(
        "SELECT started_at_ms AS at FROM workouts WHERE owner_id = ? AND started_at_ms >= ?",
        [app.ownerId, bounds[0] ?? 0],
      ),
    [app.ownerId, bounds[0]],
  );
  const { data } = useFocusedRead(read, {
    errorTitle: "Couldn't load your week",
  });
  const letters = dayLetters(bounds);
  return (
    <View style={styles.week}>
      {letters.map((l, i) => {
        const mine = (data ?? []).some(
          (w) =>
            Number(w.at) >= (bounds[i] ?? 0) &&
            Number(w.at) < (bounds[i + 1] ?? 0),
        );
        const who = [
          ...(mine ? [me(crew)] : []),
          ...people
            .filter((f) => f.trainedDays[i])
            .map((f) => ({ id: f.owner.userId, name: f.owner.displayName })),
        ];
        const today = i === letters.length - 1;
        return (
          <View
            // biome-ignore lint/suspicious/noArrayIndexKey: days are positional
            key={i}
            style={[styles.day, today && { backgroundColor: room.pad }]}
            accessible
            accessibilityLabel={`${today ? "Today" : (whenLabel(bounds[i] ?? 0, crew.nowMs) ?? "")}: ${who.length > 0 ? who.map((w) => w.name).join(", ") : "nobody"} trained`}
          >
            <View style={styles.dayHeads}>
              {who.slice(0, 5).map((w) => (
                <Head key={w.id} person={crew.personOf(w.id)} size={22} />
              ))}
            </View>
            <T as="small" tone={today ? "ink" : "soft"}>
              {l}
            </T>
          </View>
        );
      })}
    </View>
  );
}
const me = (crew: Crew) => ({ id: crew.me.id, name: "You" });

/** What the crew finished in the last two weeks, newest first. It ends; it isn't a feed. */
function Lately({ crew }: { crew: Crew }) {
  const app = useAppStore();
  const router = useRouter();
  const read = useCallback(async (db: SqlDatabase, nowMs: number) => {
    const activity = await readRecentFriendActivity(db, {
      nowMs,
      days: ACTIVITY_DAYS,
      limit: 20,
    });
    const muscles = await readMuscles(
      db,
      activity.items.flatMap((i) => i.summary.exerciseIds),
    );
    return { activity, muscles };
  }, []);
  const { data } = useFocusedRead(read, {
    errorTitle: "Couldn't load what friends did",
  });
  const shown = new Set(crew.friends.map((f) => f.owner.userId));
  const items =
    data?.activity.items.filter((i) => shown.has(i.owner.userId)) ?? [];
  if (items.length === 0) return null;
  return (
    <View>
      {items.map(({ owner, summary: s }) => {
        const when = whenLabel(Date.parse(s.workout.startedAt), crew.nowMs);
        const sub = [
          when,
          durationLabel(s.durationMs),
          volumeLabel(s.totalVolumeG, app.weightUnit),
        ]
          .filter(Boolean)
          .join("  ");
        const title = s.workout.title.trim() || "Workout";
        return (
          <BodyRow
            key={s.workout.id}
            person={crew.personOf(owner.userId)}
            heat={heatOf(
              s.exercises.map((e) => ({
                ...(data?.muscles.get(e.exerciseId) ?? {
                  primary: [],
                  secondary: [],
                }),
                sets: e.completedSetCount,
              })),
            )}
            title={`${owner.displayName}  ${title}`}
            sub={sub}
            records={s.prSets.length}
            label={`${owner.displayName}, ${title}, ${sub}${s.prSets.length > 0 ? `, ${countLabel(s.prSets.length, "record")}` : ""}`}
            hint="Shows every set"
            onPress={() =>
              router.push({
                pathname: "/friend-workout/[id]",
                params: { id: s.workout.id },
              })
            }
          />
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  self: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: 60 },
  go: { flexDirection: "row", alignItems: "center", gap: 10 },
  name: { alignItems: "center" },
  nameRow: { flexDirection: "row", alignItems: "center", gap: 4 },
  heads: {
    flexDirection: "row",
    justifyContent: "center",
    flexWrap: "wrap",
    marginTop: -8,
  },
  headCell: {
    width: 46,
    height: 46,
    alignItems: "center",
    justifyContent: "center",
    gap: 3,
  },
  headDot: { width: 5, height: 5, borderRadius: 3 },
  theirs: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    minHeight: 44,
  },
  week: { flexDirection: "row", gap: 4, marginTop: 4 },
  day: {
    flex: 1,
    alignItems: "center",
    justifyContent: "flex-end",
    borderRadius: 18,
    paddingVertical: 8,
    gap: 5,
    minHeight: 74,
  },
  dayHeads: { gap: 2, alignItems: "center" },
});
