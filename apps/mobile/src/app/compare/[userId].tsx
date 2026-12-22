import {
  type CompareRange,
  MUSCLES,
  muscleLabel,
  readFriendCompare,
  resolveExercise,
  type SqlDatabase,
} from "@lite/core";
import { type Href, useLocalSearchParams, useRouter } from "expo-router";
import { useCallback, useMemo, useState } from "react";
import { StyleSheet, View } from "react-native";
import { useCrew } from "@/crew/crew-store";
import { Gone } from "@/crew/gone";
import { heatForExercise, heatOfShares, muscleIndex } from "@/crew/heat";
import { Head, MiniBody } from "@/crew/mini";
import { Place } from "@/crew/place";
import { useAppStore } from "@/data/app-store";
import { useHiddenFriends } from "@/friends/actions";
import { setValueLabel } from "@/friends/logic";
import {
  countLabel,
  groupDigits,
  leader,
  muscleShareRows,
  percentLabel,
  sharedExerciseLeader,
  shares,
  totalTimeLabel,
  volumeOrZero,
} from "@/friends/stats";
import { useFocusedRead } from "@/friends/use-focused-read";
import type { CameraSpec, FigureSpec } from "@/stage/engine";
import type { Person } from "@/stage/people";
import { BodyTouch, Follow, stage } from "@/stage/stage";
import { Haptic } from "@/ui/haptic";
import { Icon } from "@/ui/icon";
import { Key, Pick, Press, T, useRoom } from "@/ui/kit";

const RANGES: readonly {
  value: CompareRange;
  label: string;
  spoken: string;
}[] = [
  { value: "30d", label: "30D", spoken: "30 days" },
  { value: "3m", label: "3M", spoken: "3 months" },
  { value: "1y", label: "1Y", spoken: "1 year" },
  { value: "all", label: "All", spoken: "All time" },
];
const CAMERA: CameraSpec = {
  at: [0, 0.94, 0],
  height: 2.0,
  width: 2.05,
  pitch: 0.1,
};
const SHOWN = 6;
type Measure =
  "workoutCount" | "durationMs" | "totalVolumeG" | "totalCompletedSets";

/** You and a friend, side by side. Touch a muscle and both answer. */
export default function CompareScreen() {
  const app = useAppStore();
  const router = useRouter();
  const crew = useCrew();
  const { userId } = useLocalSearchParams<{ userId: string }>();
  const [range, setRange] = useState<CompareRange>("30d");
  const [muscle, setMuscle] = useState<string | null>(null);
  const [all, setAll] = useState(false);
  const [back, setBack] = useState(false);
  const [measure, setMeasure] = useState<Measure | null>(null);
  const read = useCallback(
    (db: SqlDatabase, nowMs: number) =>
      readFriendCompare(db, {
        selfId: app.ownerId,
        friendId: userId,
        nowMs,
        range,
      }),
    [app.ownerId, userId, range],
  );
  const { data, refreshing, onRefresh } = useFocusedRead(read, {
    errorTitle: "Couldn't compare",
  });
  const hidden = useHiddenFriends().has(userId);
  const { me } = crew;
  const them = crew.personOf(userId);
  // A slow read must not show the old range under the new one.
  const now = data?.range === range ? data : null;
  const rows = useMemo(
    () =>
      now
        ? muscleShareRows(
            now.self.muscleDistribution,
            now.friend.muscleDistribution,
            MUSCLES.length,
          )
        : [],
    [now],
  );
  const share = rows.find((r) => r.muscle === muscle);
  /** Whoever has more of what you touched steps forward. -1 is you, 1 is them. */
  const ahead = !now
    ? 0
    : muscle
      ? leader(share?.self ?? 0, share?.friend ?? 0)
      : measure
        ? leader(now.self[measure], now.friend[measure])
        : 0;
  const figures = useMemo<FigureSpec[]>(() => {
    const select = muscle ? muscleIndex(muscle) : -1;
    const yaw = back ? Math.PI : 0;
    return [
      {
        id: me.id,
        person: me,
        at: [-0.5, ahead === -1 ? 0.55 : ahead === 1 ? -0.35 : 0],
        heat: heatOfShares(now?.self.muscleDistribution ?? {}),
        select,
        yaw: yaw + 0.12,
        map: true,
      },
      {
        id: them.id,
        person: them,
        at: [0.5, ahead === 1 ? 0.55 : ahead === -1 ? -0.35 : 0],
        heat: heatOfShares(now?.friend.muscleDistribution ?? {}),
        select,
        yaw: yaw - 0.12,
        map: true,
      },
    ];
  }, [ahead, back, me, muscle, now, them]);

  if (
    hidden ||
    (data && (data.friend.owner === null || data.friend.owner.self))
  )
    return (
      <Gone title="Not friends any more" onBack={() => router.dismissTo("/")} />
    );
  const name = data?.friend.owner?.displayName ?? "";
  const unit = app.weightUnit;
  const touch = (m: number) => {
    const next = MUSCLES[m];
    if (!next) return;
    Haptic.touch();
    stage.pump(me.id, [m], 0.6);
    stage.pump(them.id, [m], 0.6);
    setMeasure(null);
    setMuscle((old) => (old === next ? null : next));
  };
  const weigh = (m: Measure) => {
    Haptic.arrive();
    setMeasure((old) => (old === m ? null : m));
  };
  const turn = () => {
    Haptic.turn();
    setBack((b) => !b);
  };
  const works = (id: string) => {
    const x = resolveExercise(id);
    return (
      muscle === null ||
      x?.primaryMuscles.includes(muscle as never) ||
      x?.secondaryMuscles.includes(muscle as never)
    );
  };
  const shared = (now?.sharedExercises ?? []).filter((e) =>
    works(e.exerciseId),
  );
  return (
    <Place
      person={null}
      figures={figures}
      camera={CAMERA}
      floor={{ radius: 1.4 }}
      open={0.52}
      refreshing={refreshing}
      onRefresh={onRefresh}
      top={
        <Key
          icon="turn"
          label={back ? "Show fronts" : "Show backs"}
          onPress={turn}
          haptic={null}
        />
      }
      over={
        <>
          <Follow id={me.id} point="head" dy={-34} width={150}>
            {muscle ? (
              <T as="title">{percentLabel(share?.self ?? 0)}</T>
            ) : (
              <T as="num">You</T>
            )}
          </Follow>
          <Follow id={them.id} point="head" dy={-34} width={150}>
            {muscle ? (
              <T as="title">{percentLabel(share?.friend ?? 0)}</T>
            ) : (
              <T as="num" numberOfLines={1}>
                {name}
              </T>
            )}
          </Follow>
        </>
      }
      touch={
        <BodyTouch
          id={null}
          style={styles.fill}
          onMuscle={touch}
          onSwipe={turn}
          label={`You and ${name}. ${rows
            .slice(0, 6)
            .map(
              (r) =>
                `${r.label}: you ${percentLabel(r.self)}, ${name} ${percentLabel(r.friend)}`,
            )
            .join(". ")}`}
          valueText={
            muscle
              ? `${muscleLabel(muscle)}, you ${percentLabel(share?.self ?? 0)}, ${name} ${percentLabel(share?.friend ?? 0)} of sets`
              : "Whole body"
          }
          onStep={(d) =>
            touch(
              ((muscle ? muscleIndex(muscle) : d === 1 ? -1 : MUSCLES.length) +
                d +
                MUSCLES.length) %
                MUSCLES.length,
            )
          }
        />
      }
    >
      <Pick
        label="Time range"
        value={range}
        options={RANGES}
        onChange={setRange}
      />
      {muscle && (
        <Press
          label={`${muscleLabel(muscle)}, share of each one's own sets. Clear`}
          onPress={() => setMuscle(null)}
          style={styles.chosen}
        >
          <T as="title">{muscleLabel(muscle)}</T>
          <Cross />
        </Press>
      )}
      {now && now.self.workoutCount + now.friend.workoutCount === 0 && (
        <T as="title">Nobody trained</T>
      )}
      {now &&
        !muscle &&
        now.self.workoutCount + now.friend.workoutCount > 0 && (
          <View style={{ gap: 16 }}>
            <Tug
              label="workouts"
              on={measure === "workoutCount"}
              onPress={() => weigh("workoutCount")}
              name={name}
              them={them}
              me={me}
              a={now.self.workoutCount}
              b={now.friend.workoutCount}
              format={groupDigits}
            />
            <Tug
              label="time"
              on={measure === "durationMs"}
              onPress={() => weigh("durationMs")}
              name={name}
              them={them}
              me={me}
              a={now.self.durationMs}
              b={now.friend.durationMs}
              format={(ms) =>
                totalTimeLabel(ms).replace(
                  / h (\d+) min/,
                  (_, m: string) => `:${m.padStart(2, "0")} h`,
                )
              }
            />
            <Tug
              label="lifted"
              on={measure === "totalVolumeG"}
              onPress={() => weigh("totalVolumeG")}
              name={name}
              them={them}
              me={me}
              a={now.self.totalVolumeG}
              b={now.friend.totalVolumeG}
              format={(g) => volumeOrZero(g, unit)}
            />
            <Tug
              label="sets"
              on={measure === "totalCompletedSets"}
              onPress={() => weigh("totalCompletedSets")}
              name={name}
              them={them}
              me={me}
              a={now.self.totalCompletedSets}
              b={now.friend.totalCompletedSets}
              format={groupDigits}
            />
          </View>
        )}
      {(all ? shared : shared.slice(0, SHOWN)).map((e) => {
        const lead = sharedExerciseLeader(e.self, e.friend);
        const mine = e.self.bestSet ? setValueLabel(e.self.bestSet, unit) : "–";
        const theirs = e.friend.bestSet
          ? setValueLabel(e.friend.bestSet, unit)
          : "–";
        const x = resolveExercise(e.exerciseId);
        const title = e.exerciseName ?? "Unknown exercise";
        return (
          <Press
            key={e.exerciseId}
            give={0.98}
            label={`${title}: you ${mine}, ${countLabel(e.self.completedSetCount, "set")}. ${name} ${theirs}, ${countLabel(e.friend.completedSetCount, "set")}. ${lead === 0 ? "Even" : lead === -1 ? "You're ahead" : `${name} is ahead`}`}
            onPress={() =>
              router.push({
                pathname: "/leaderboards",
                params: { exerciseId: e.exerciseId },
              } as unknown as Href)
            }
            style={styles.shared}
          >
            <Side value={mine} person={me} lead={lead === -1} />
            <View style={styles.middle}>
              <MiniBody person={me} heat={heatForExercise(x)} size={46} crop />
              <T as="small" numberOfLines={2} style={{ textAlign: "center" }}>
                {title.replace(/ - .*$/, "")}
              </T>
            </View>
            <Side value={theirs} person={them} lead={lead === 1} />
          </Press>
        );
      })}
      {!all && shared.length > SHOWN && (
        <View style={{ alignItems: "center" }}>
          <Key
            icon="down"
            label={`All ${shared.length} lifts you share`}
            onPress={() => setAll(true)}
          />
        </View>
      )}
    </Place>
  );
}

function Cross() {
  const room = useRoom();
  return <Icon name="close" size={18} color={room.ink} />;
}

function Side({
  value,
  person,
  lead,
}: {
  value: string;
  person: Person;
  lead: boolean;
}) {
  const room = useRoom();
  return (
    <View style={styles.side}>
      <View style={{ height: 26, justifyContent: "center" }}>
        {lead ? (
          <Icon name="peak" size={22} color={room.heatInk} weight={3} />
        ) : (
          <Head person={person} size={18} off />
        )}
      </View>
      <T as="num" style={{ fontSize: 16, textAlign: "center" }}>
        {value}
      </T>
    </View>
  );
}

/** A rope between two people. The mark sits nearer whoever has more. */
function Tug({
  label,
  a,
  b,
  format,
  me,
  them,
  name,
  on,
  onPress,
}: {
  label: string;
  on: boolean;
  onPress: () => void;
  a: number;
  b: number;
  format: (n: number) => string;
  me: Person;
  them: Person;
  name: string;
}) {
  const room = useRoom();
  const [x, y] = shares(a, b);
  const lead = leader(a, b);
  return (
    <Press
      label={`${label}: you ${format(a)}, ${name} ${format(b)}`}
      hint="Whoever has more steps forward"
      selected={on}
      haptic={null}
      give={0.98}
      onPress={onPress}
      style={{ gap: 6 }}
    >
      <View style={styles.tug}>
        <T
          as={lead === -1 ? "title" : "num"}
          tone={lead === 1 ? "soft" : "ink"}
          style={styles.fill}
          numberOfLines={1}
        >
          {format(a)}
        </T>
        <T as="small" tone="soft">
          {label}
        </T>
        <T
          as={lead === 1 ? "title" : "num"}
          tone={lead === -1 ? "soft" : "ink"}
          style={[styles.fill, { textAlign: "right" }]}
          numberOfLines={1}
        >
          {format(b)}
        </T>
      </View>
      <View style={[styles.rope, on && { height: 22 }]}>
        <View
          style={{
            flex: x + y === 0 ? 1 : Math.max(0.02, x),
            backgroundColor: x + y === 0 ? room.pad : me.body,
            borderRadius: 7,
          }}
        />
        <View
          style={{
            flex: x + y === 0 ? 1 : Math.max(0.02, y),
            backgroundColor: x + y === 0 ? room.pad : them.body,
            borderRadius: 7,
          }}
        />
      </View>
    </Press>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  chosen: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    minHeight: 44,
  },
  tug: { flexDirection: "row", alignItems: "center", gap: 8 },
  rope: { flexDirection: "row", height: 14, gap: 4 },
  shared: { flexDirection: "row", alignItems: "center", minHeight: 88 },
  side: { flex: 1, alignItems: "center", gap: 2 },
  middle: { width: 130, alignItems: "center", gap: 4 },
});
