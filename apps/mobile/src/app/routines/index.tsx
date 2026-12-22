import {
  type RoutineFolderView,
  type RoutineSummary,
  resolveExerciseName,
  type SqlDatabase,
  type Uuid,
} from "@lite/core";
import { useRouter } from "expo-router";
import { useCallback, useMemo, useState } from "react";
import { StyleSheet, View } from "react-native";
import { useCrew } from "@/crew/crew-store";
import { COLD, heatForExercise, heatOf, readMuscles } from "@/crew/heat";
import { MiniBody } from "@/crew/mini";
import { Mark, Place } from "@/crew/place";
import { BodyRow } from "@/crew/rows";
import { useAppStore } from "@/data/app-store";
import { useExerciseCatalog } from "@/exercises/use-exercise-catalog";
import { useFocusedRead } from "@/friends/use-focused-read";
import { useRoutineActions } from "@/routines/actions";
import { useRoutineList } from "@/routines/data";
import {
  groupRoutines,
  notePreview,
  plural,
  routineCounts,
} from "@/routines/logic";
import { confirmAction } from "@/settings/confirm";
import type { CameraSpec, FigureSpec } from "@/stage/engine";
import { BodyTouch, stage } from "@/stage/stage";
import { Haptic } from "@/ui/haptic";
import { Icon } from "@/ui/icon";
import { Act, Bar, Field, Key, Press, Sheet, T, useRoom } from "@/ui/kit";

type Menu =
  | { kind: "routine" | "move"; routine: RoutineSummary }
  | { kind: "folder"; folder: RoutineFolderView }
  | { kind: "name"; folder: RoutineFolderView | null }
  | { kind: "new" };
const CAMERA: CameraSpec = {
  at: [0, 0.94, 0],
  height: 2.0,
  width: 1.2,
  pitch: 0.1,
};

/** Routines are things you try on: swipe, and your body wears the next one. */
export default function RoutinesScreen() {
  const router = useRouter();
  const { me } = useCrew();
  const { data, error, refresh } = useRoutineList();
  const catalog = useExerciseCatalog();
  const actions = useRoutineActions(refresh);
  const [worn, setWorn] = useState<Uuid | null>(null);
  const [menu, setMenu] = useState<Menu | null>(null);
  const [name, setName] = useState("");
  const [nameError, setNameError] = useState<string | null>(null);

  const groups = useMemo(() => (data ? groupRoutines(data) : null), [data]);
  const order = useMemo(
    () =>
      groups
        ? [...groups.unfiled, ...groups.folders.flatMap((f) => f.routines)]
        : [],
    [groups],
  );
  const on = order.find((r) => r.id === worn) ?? order[0] ?? null;
  const ids = order.flatMap((r) => r.exerciseIds).join();
  const read = useCallback(
    (db: SqlDatabase) => readMuscles(db, ids === "" ? [] : ids.split(",")),
    [ids],
  );
  const { data: muscles } = useFocusedRead(read, {
    errorTitle: "Couldn't load routines",
  });
  // About three sets a lift, the same for each, so the body shows what a routine is for.
  const heats = useMemo(
    () =>
      new Map(
        order.map((r) => [
          r.id,
          heatOf(
            r.exerciseIds.map((x) => ({
              ...(muscles?.get(x) ?? { primary: [], secondary: [] }),
              sets: 4,
            })),
          ),
        ]),
      ),
    [muscles, order],
  );
  const heat = on ? (heats.get(on.id) ?? COLD) : COLD;
  const figures = useMemo<FigureSpec[]>(
    () => [
      {
        id: me.id,
        person: me,
        at: [0, 0],
        heat,
        ...(data && !on && { move: "offer" as const }),
      },
    ],
    [data, heat, me, on],
  );

  const wear = (r: RoutineSummary, d: -1 | 1 = 1) => {
    if (r.id === on?.id) return;
    Haptic.arrive();
    // One full turn, like changing in front of a mirror.
    if (!stage.calm) stage.twirl(me.id, d);
    setWorn(r.id);
  };
  const step = (d: -1 | 1) => {
    if (order.length < 2 || !on) return Haptic.refuse();
    const next = order[(order.indexOf(on) + d + order.length) % order.length];
    if (next) wear(next, d);
  };
  const edit = (id: Uuid) =>
    router.push({ pathname: "/routines/edit", params: { id } });
  const nameOf = (id: Uuid) =>
    resolveExerciseName(id, catalog.customById) ?? "Exercise";
  const open = (m: Menu) => {
    if (m.kind === "name") setName(m.folder?.name ?? "");
    setNameError(null);
    setMenu(m);
  };
  const saveFolder = async () => {
    if (menu?.kind !== "name") return;
    setNameError(null);
    const r = menu.folder
      ? await actions.renameFolder(menu.folder.id, name)
      : await actions.createFolder(name);
    if (r.ok) setMenu(null);
    else if (r.message !== null) setNameError(r.message);
  };
  const removeRoutine = async (r: RoutineSummary) => {
    setMenu(null);
    if (
      await confirmAction({
        title: `Delete ${r.name}?`,
        message: "Workouts you did with it stay.",
        confirm: "Delete",
        destructive: true,
      })
    )
      await actions.remove(r.id);
  };
  const removeFolder = async (f: RoutineFolderView) => {
    setMenu(null);
    if (
      await confirmAction({
        title: `Delete ${f.name}?`,
        message:
          f.routineCount > 0
            ? "Its routines stay, outside any folder."
            : "It's empty.",
        confirm: "Delete",
        destructive: true,
      })
    )
      await actions.deleteFolder(f.id);
  };
  const grid = (list: readonly RoutineSummary[]) => (
    <View style={styles.grid}>
      {list.map((r) => (
        <Outfit
          key={r.id}
          routine={r}
          heat={heats.get(r.id) ?? COLD}
          on={r.id === on?.id}
          onPress={() => wear(r)}
          onMore={() => open({ kind: "routine", routine: r })}
        />
      ))}
    </View>
  );

  return (
    <Place
      person={me}
      figures={figures}
      camera={CAMERA}
      open={0.5}
      touch={
        <BodyTouch
          id={null}
          style={styles.fill}
          label={on ? `Wearing ${on.name}` : "No routines"}
          valueText={on?.name ?? "None"}
          onSwipe={(d) => step(d === -1 ? 1 : -1)}
          onStep={step}
          onPerson={() => on && edit(on.id)}
        />
      }
      top={
        <Key
          icon="plus"
          label="New routine or folder"
          onPress={() => open({ kind: "new" })}
        />
      }
      {...(on && {
        dock: (
          <>
            <Key
              icon="edit"
              size={60}
              label={`Edit ${on.name}`}
              onPress={() => edit(on.id)}
            />
            <View style={styles.fill}>
              <Bar
                icon="lift"
                label="Start"
                spoken={`Start ${on.name}`}
                haptic={null}
                busy={actions.busy?.kind === "start"}
                disabled={actions.busy !== null}
                onPress={() => void actions.start(on)}
              />
            </View>
            <Key
              icon="more"
              size={60}
              label={`${on.name} options`}
              onPress={() => open({ kind: "routine", routine: on })}
            />
          </>
        ),
      })}
    >
      {error !== null && !data ? (
        <>
          <T as="title">Couldn't load routines</T>
          <T tone="soft">{error}</T>
          <Bar label="Try again" icon="sync" onPress={() => void refresh()} />
        </>
      ) : null}
      {data && order.length === 0 && (
        <Bar
          tall
          icon="plus"
          label="Routine"
          spoken="New routine"
          onPress={() => router.push("/routines/edit")}
        />
      )}
      {on && (
        <View>
          <View style={styles.head}>
            {order.length > 1 && (
              <Key
                icon="back"
                size={44}
                tone="bare"
                label="Previous routine"
                haptic={null}
                onPress={() => step(-1)}
              />
            )}
            <View style={styles.name}>
              <T as="big" numberOfLines={1} accessibilityRole="header">
                {on.name}
              </T>
              <T as="small" tone="soft" accessibilityLabel={routineCounts(on)}>
                {plural(on.setCount, "set")}
              </T>
            </View>
            {order.length > 1 && (
              <Key
                icon="next"
                size={44}
                tone="bare"
                label="Next routine"
                haptic={null}
                onPress={() => step(1)}
              />
            )}
          </View>
          {notePreview(on.notes) && (
            <T tone="soft" style={{ textAlign: "center" }}>
              {notePreview(on.notes)}
            </T>
          )}
          {on.exerciseIds.map((x) => (
            <BodyRow
              key={x}
              person={me}
              crop
              size={50}
              heat={heatForExercise({
                primaryMuscles: muscles?.get(x)?.primary ?? [],
                secondaryMuscles: muscles?.get(x)?.secondary ?? [],
              })}
              title={nameOf(x).replace(/ - .*$/, "")}
              label={nameOf(x)}
              onPress={() =>
                router.push({ pathname: "/exercises/[id]", params: { id: x } })
              }
            />
          ))}
        </View>
      )}
      {groups &&
        order.length > 0 &&
        groups.unfiled.length > 0 &&
        (groups.unfiled.length > 1 || groups.folders.length > 0) &&
        grid(groups.unfiled)}
      {groups?.folders.map(({ folder, routines }) => (
        <View key={folder.id}>
          <Mark
            right={
              <Key
                icon="more"
                size={44}
                tone="bare"
                label={`${folder.name} options`}
                onPress={() => open({ kind: "folder", folder })}
              />
            }
          >
            <FolderName name={folder.name} />
          </Mark>
          {routines.length > 0 ? (
            grid(routines)
          ) : (
            <Bar
              tone="pad"
              icon="plus"
              label=""
              spoken={`New routine in ${folder.name}`}
              onPress={() =>
                router.push({
                  pathname: "/routines/edit",
                  params: { folderId: folder.id },
                })
              }
            />
          )}
        </View>
      ))}

      <Sheet
        visible={menu !== null}
        onClose={() => setMenu(null)}
        title={
          menu?.kind === "routine" || menu?.kind === "move"
            ? menu.routine.name
            : menu?.kind === "folder"
              ? menu.folder.name
              : undefined
        }
      >
        {menu?.kind === "new" && (
          <>
            <Act
              icon="plans"
              label="Routine"
              spoken="New routine"
              onPress={() => {
                setMenu(null);
                router.push("/routines/edit");
              }}
            />
            <Act
              icon="folder"
              label="Folder"
              spoken="New folder"
              onPress={() => open({ kind: "name", folder: null })}
            />
          </>
        )}
        {menu?.kind === "routine" && (
          <>
            <Act
              icon="edit"
              label="Edit"
              onPress={() => {
                setMenu(null);
                edit(menu.routine.id);
              }}
            />
            <Act
              icon="same"
              label="Duplicate"
              onPress={() => {
                setMenu(null);
                void actions.duplicate(menu.routine.id);
              }}
            />
            <Act
              icon="folder"
              label="Move"
              spoken="Move to a folder"
              onPress={() => open({ kind: "move", routine: menu.routine })}
            />
            <Act
              icon="trash"
              label="Delete"
              danger
              onPress={() => void removeRoutine(menu.routine)}
            />
          </>
        )}
        {menu?.kind === "move" && (
          <>
            <Act
              icon="close"
              label="No folder"
              selected={menu.routine.folderId === null}
              onPress={() => {
                setMenu(null);
                void actions.move(menu.routine.id, null);
              }}
            />
            {data?.folders.map((f) => (
              <Act
                key={f.id}
                icon="folder"
                label={f.name}
                selected={menu.routine.folderId === f.id}
                onPress={() => {
                  setMenu(null);
                  void actions.move(menu.routine.id, f.id);
                }}
              />
            ))}
            <Act
              icon="plus"
              label="New folder"
              onPress={() => open({ kind: "name", folder: null })}
            />
          </>
        )}
        {menu?.kind === "folder" && (
          <>
            <Act
              icon="plus"
              label="Routine"
              spoken={`New routine in ${menu.folder.name}`}
              onPress={() => {
                setMenu(null);
                router.push({
                  pathname: "/routines/edit",
                  params: { folderId: menu.folder.id },
                });
              }}
            />
            <Act
              icon="edit"
              label="Rename"
              onPress={() => open({ kind: "name", folder: menu.folder })}
            />
            <Act
              icon="trash"
              label="Delete"
              danger
              onPress={() => void removeFolder(menu.folder)}
            />
          </>
        )}
        {menu?.kind === "name" && (
          <>
            <Field
              label="Folder name"
              icon="folder"
              value={name}
              onChangeText={(t) => {
                setName(t);
                setNameError(null);
              }}
              autoFocus
              error={nameError}
              onSubmitEditing={() => void saveFolder()}
              returnKeyType="done"
            />
            <Bar
              icon="check"
              label="Save"
              busy={actions.busy !== null}
              onPress={() => void saveFolder()}
            />
          </>
        )}
      </Sheet>
    </Place>
  );
}

function FolderName({ name }: { name: string }) {
  const room = useRoom();
  return (
    <View style={styles.folder}>
      <Icon name="folder" size={20} color={room.soft} />
      <T as="title" accessibilityRole="header">
        {name}
      </T>
    </View>
  );
}

function Outfit({
  routine,
  heat,
  on,
  onPress,
  onMore,
}: {
  routine: RoutineSummary;
  heat: readonly number[];
  on: boolean;
  onPress: () => void;
  onMore: () => void;
}) {
  const room = useRoom();
  const { me } = useCrew();
  return (
    <View style={styles.cell}>
      <Press
        label={`${routine.name}, ${routineCounts(routine)}`}
        hint="Puts it on. Hold for options"
        selected={on}
        haptic={null}
        onPress={onPress}
        onLongPress={onMore}
        style={[styles.outfit, { backgroundColor: on ? room.solid : room.pad }]}
      >
        <MiniBody person={me} heat={heat} size={96} />
        <T as="small" tone={on ? "onSolid" : "ink"} numberOfLines={1}>
          {routine.name}
        </T>
      </Press>
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  head: { flexDirection: "row", alignItems: "center", minHeight: 60 },
  name: { flex: 1, alignItems: "center" },
  grid: { flexDirection: "row", flexWrap: "wrap", marginHorizontal: -4 },
  cell: { width: "33.33%", padding: 4 },
  outfit: {
    borderRadius: 26,
    alignItems: "center",
    paddingVertical: 12,
    paddingHorizontal: 6,
    gap: 6,
  },
  folder: { flexDirection: "row", alignItems: "center", gap: 8 },
});
