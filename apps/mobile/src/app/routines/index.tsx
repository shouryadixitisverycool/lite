import type { RoutineFolderView, Uuid } from "@lite/core";
import { useRouter } from "expo-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  RefreshControl,
  View,
  type ViewInstance,
} from "react-native";
import { useAppStore } from "@/data/app-store";
import { useRoutineActions } from "@/routines/actions";
import { useRoutinePage } from "@/routines/data";
import { takeSaved } from "@/routines/last-saved";
import { plural } from "@/routines/logic";
import {
  folderTabs,
  OTHER,
  type Picked,
  placeOf,
  spokenWhen,
  whenText,
} from "@/routines/page";
import { useRoutineMenus } from "@/routines/routine-menus";
import {
  createSwitchGate,
  EmptyStage,
  heatOf,
  RoutineStage,
} from "@/routines/routine-stage";
import { useNowToday } from "@/routines/use-today";
import { people } from "@/stage/engine";
import { useLogSafe } from "@/sync/connection-sheet";
import { ConnectionTitle } from "@/sync/connection-title";
import { Button } from "@/ui/button";
import { Haptic } from "@/ui/haptic";
import { IconButton } from "@/ui/icon-button";
import { FailedRead } from "@/ui/message-page";
import { PillButton } from "@/ui/pill-button";
import { Popover, useBeside } from "@/ui/popover";
import { Segmented } from "@/ui/segmented";
import { useTabRoom } from "@/ui/tab-room";
import { themedStyles, useColors } from "@/ui/theme";
import { Ticks } from "@/ui/ticks";
import { useActiveWorkout } from "@/workout/active-workout";

const NO_LIFTS: never[] = [];

/**
 * The Routines tab: one routine at a time, today's first. A sideways swipe or
 * a line under it goes to the next one in the folder, and the folders are
 * tabs. Deleting a folder keeps its routines, under Other.
 */
export default function RoutinesScreen() {
  const styles = useStyles();
  const c = useColors();
  const room = useTabRoom();
  const app = useAppStore();
  const router = useRouter();
  const { data, failed, refresh } = useRoutinePage();
  const { workout } = useActiveWorkout();
  const nowMs = useNowToday();
  const actions = useRoutineActions(refresh);
  const [refreshing, setRefreshing] = useState(false);
  const [picked, setPicked] = useState<Picked | null>(null);
  const tabs = useMemo(() => (data ? folderTabs(data.list) : null), [data]);
  // One you just copied. The list may not have it yet.
  const [copied, setCopied] = useState<Uuid | null>(null);
  const copyIsIn = copied !== null && data?.lifts.has(copied) === true;
  if (copyIsIn) {
    setCopied(null);
    setPicked({ id: copied, tab: OTHER, index: 0 });
  }
  // Once you look at something else, a copy that comes late doesn't move you.
  const pick = useCallback((p: Picked) => {
    setCopied(null);
    setPicked(p);
  }, []);
  // One you just made or saved is the one to see. What was saved before this page opened isn't news.
  useEffect(() => void takeSaved(() => true), []);
  useEffect(() => {
    const id = takeSaved((r) => data?.lifts.has(r) === true);
    if (id) pick({ id, tab: OTHER, index: 0 });
  }, [data, pick]);

  const onRefresh = () => {
    Haptic.tick();
    setRefreshing(true);
    void app.sync
      .refresh()
      .then(refresh)
      .finally(() => setRefreshing(false));
  };
  const safe = useLogSafe();
  const newRoutine = useCallback(
    (folderId?: Uuid) =>
      router.push(
        folderId
          ? { pathname: "/routines/edit", params: { folderId } }
          : "/routines/edit",
      ),
    [router],
  );
  const edit = (id: Uuid) =>
    router.push({ pathname: "/routines/edit", params: { id } });

  const place = data && tabs ? placeOf(tabs, picked, data, nowMs) : null;
  const folder = place?.tab.folder ?? null;
  const routine = place?.routine;
  const list = place?.tab.routines ?? [];
  const livePlace = useRef<{
    tab: string;
    index: number;
    list: typeof list;
  } | null>(null);
  livePlace.current = place
    ? { tab: place.tab.key, index: place.index, list }
    : null;
  const turnTo = (index: number) =>
    place && pick({ tab: place.tab.key, index, id: list[index]?.id ?? null });
  const stepBy = (by: 1 | -1) => {
    const cur = livePlace.current;
    if (!cur) return;
    const nextIndex = cur.index + by;
    if (nextIndex < 0 || nextIndex >= cur.list.length) return;
    cur.index = nextIndex;
    Haptic.tick();
    pick({
      tab: cur.tab,
      index: nextIndex,
      id: cur.list[nextIndex]?.id ?? null,
    });
  };
  const switchGate = useMemo(createSwitchGate, []);
  useEffect(() => () => switchGate.cancel(), [switchGate]);
  const switchWithHeat = (next: Picked, routineId: Uuid | undefined) => {
    // Cancel any pending swipe/lift first so its cleanup cannot clobber the new heat.
    switchGate.cancel();
    people.previewHeat(
      heatOf((routineId ? data?.lifts.get(routineId) : undefined) ?? NO_LIFTS),
    );
    switchGate.schedule(() => {
      const nextList = tabs?.find((t) => t.key === next.tab)?.routines ?? [];
      livePlace.current = { tab: next.tab, index: next.index, list: nextList };
      pick(next);
    });
  };
  // Keeps to the routine that shows, wherever it goes next.
  const stay = () => place && turnTo(place.index);
  // Note which one shows, for when it moves or goes: you may have picked it by
  // its folder or its id alone, or it's the neighbour of one that's deleted.
  if (
    picked &&
    routine &&
    !copyIsIn &&
    // A folder you just made may not be in the list yet.
    (picked.id !== null || picked.tab === place.tab.key) &&
    (picked.id !== routine.id ||
      picked.tab !== place.tab.key ||
      picked.index !== place.index)
  )
    setPicked({ tab: place.tab.key, index: place.index, id: routine.id });
  const more = useRef<ViewInstance>(null);
  // Where the header's menus open. Android can report a wrong place for a button in the stack's own header.
  const corner = useRef<ViewInstance>(null);
  const create = useBeside();
  const menus = useRoutineMenus({
    routines: data?.list.routines ?? [],
    folders: data?.list.folders ?? [],
    actions: {
      ...actions,
      // What you make is what you see, and a deleted one's neighbour takes its place.
      duplicate: async (id) => {
        const copy = await actions.duplicate(id);
        if (copy) setCopied(copy);
        return copy;
      },
      createFolder: async (name) => {
        const r = await actions.createFolder(name);
        if (r.ok) pick({ tab: r.folderId, index: 0, id: null });
        return r;
      },
      remove: (id) => {
        stay();
        return actions.remove(id);
      },
      move: (id, to) => {
        stay();
        return actions.move(id, to);
      },
      deleteFolder: (id) => {
        stay();
        return actions.deleteFolder(id);
      },
    },
    onEdit: edit,
  });
  const header = (
    <ConnectionTitle
      title="Routines"
      shows="act"
      safe={safe}
      beside={folder ? 96 : 48}
      headerRight={() =>
        data ? (
          <HeaderMenus
            folder={folder}
            onNew={() => create.open(corner.current)}
            onFolder={(f) => menus.openFolder(f, corner.current)}
          />
        ) : null
      }
    />
  );
  if (!data || !tabs)
    return (
      <View style={styles.message}>
        {header}
        {!failed ? (
          <ActivityIndicator
            color={c.primary}
            style={styles.loading}
            accessibilityLabel="Loading routines"
          />
        ) : (
          <FailedRead
            embedded
            title="Couldn't load routines"
            retry={() => void refresh()}
          />
        )}
      </View>
    );

  const refreshControl = (
    <RefreshControl
      refreshing={refreshing}
      onRefresh={onRefresh}
      tintColor={c.primary}
      colors={[c.primary]}
    />
  );

  return (
    <View style={styles.page}>
      {header}
      <View ref={corner} collapsable={false} style={styles.corner} />
      {place && tabs.length > 1 && (
        <Segmented
          scrolls
          label="Folder"
          options={tabs.map((t) => ({
            value: t.key,
            label: t.name,
            spoken: `${t.name}, ${plural(t.routines.length, "routine")}`,
          }))}
          value={place.tab.key}
          onChange={(tab) => {
            if (tab === place.tab.key) return;
            const first = tabs.find((t) => t.key === tab)?.routines[0]?.id;
            switchWithHeat({ tab, index: 0, id: null }, first);
          }}
        />
      )}
      {routine && place ? (
        <RoutineStage
          routine={routine}
          lifts={data.lifts.get(routine.id) ?? NO_LIFTS}
          previousLifts={
            place.index > 0
              ? (data.lifts.get(list[place.index - 1]?.id ?? "") ?? NO_LIFTS)
              : undefined
          }
          nextLifts={
            place.index < list.length - 1
              ? (data.lifts.get(list[place.index + 1]?.id ?? "") ?? NO_LIFTS)
              : undefined
          }
          switchGate={switchGate}
          when={whenText(routine, data.lastMs.get(routine.id), nowMs)}
          spokenWhen={spokenWhen(routine, data.lastMs.get(routine.id), nowMs)}
          unit={app.weightUnit}
          hasPrevious={place.index > 0}
          hasNext={place.index < list.length - 1}
          canStep={(by) => {
            const cur = livePlace.current;
            if (!cur) return false;
            const i = cur.index + by;
            return i >= 0 && i < cur.list.length;
          }}
          refreshControl={refreshControl}
          onStep={stepBy}
          onEdit={() => edit(routine.id)}
          onLook={stay}
          onOpenLift={({ exerciseId }) =>
            router.push({
              pathname: "/exercises/[id]",
              params: { id: exerciseId },
            })
          }
        />
      ) : (
        <EmptyStage
          title={place ? "Empty" : "Plan your first routine"}
          refreshControl={refreshControl}
        />
      )}
      <Ticks
        items={list.map((r) => ({ key: r.id, name: r.name }))}
        index={place?.index ?? 0}
        onPick={(i) => {
          Haptic.tick();
          if (!place || i === place.index) return;
          const id = list[i]?.id;
          switchWithHeat({ tab: place.tab.key, index: i, id: id ?? null }, id);
        }}
      />
      <View
        style={[
          styles.foot,
          !routine && styles.alone,
          { paddingBottom: room + 12 },
        ]}
      >
        <View style={styles.main}>
          {routine ? (
            <Button
              haptic="none"
              label="Start"
              // The workout that runs is the one to go on with.
              kind={workout ? "secondary" : "primary"}
              tall
              busy={
                actions.busy?.kind === "start" && actions.busy.id === routine.id
              }
              disabled={actions.busy !== null && actions.busy.kind !== "start"}
              accessibilityLabel={`Start ${routine.name}`}
              onPress={() => void actions.start(routine)}
            />
          ) : (
            <Button
              haptic="none"
              label="New routine"
              kind="primary"
              accessibilityLabel={
                folder ? `New routine in ${folder.name}` : "New routine"
              }
              onPress={() => newRoutine(folder?.id)}
            />
          )}
        </View>
        {routine && (
          <View ref={more} collapsable={false}>
            <IconButton
              icon="more_horiz"
              label={`More for ${routine.name}`}
              onPress={() => menus.openRoutine(routine, more.current)}
            />
          </View>
        )}
      </View>
      <Popover spot={create.spot} onClose={create.close}>
        <PillButton
          label="New routine"
          haptic="none"
          onPress={() => {
            create.close();
            newRoutine(folder?.id);
          }}
        />
        <PillButton
          label="New folder"
          onPress={() => {
            create.close();
            menus.openNewFolder(corner.current);
          }}
        />
      </Popover>
      {menus.card}
    </View>
  );
}

/** What's in the header. */
function HeaderMenus({
  folder,
  onNew,
  onFolder,
}: {
  /** The one whose routines show. */
  folder: RoutineFolderView | null;
  onNew: () => void;
  onFolder: (folder: RoutineFolderView) => void;
}) {
  const styles = useStyles();
  return (
    <View style={styles.header}>
      <IconButton icon="add" label="New" color="text" onPress={onNew} />
      {folder && (
        <IconButton
          icon="more_horiz"
          label={`More for ${folder.name} folder`}
          color="text"
          onPress={() => onFolder(folder)}
        />
      )}
    </View>
  );
}

const useStyles = themedStyles(() => ({
  page: { flex: 1, paddingTop: 12 },
  // As wide as the button over it, and low enough for the menu to clear the header.
  corner: {
    position: "absolute",
    top: 8,
    right: 8,
    width: 48,
    height: 0,
    pointerEvents: "none",
  },
  header: { flexDirection: "row" },
  message: { padding: 16 },
  loading: { marginTop: 48 },
  foot: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingTop: 8,
    paddingLeft: 16,
    paddingRight: 4,
  },
  alone: { paddingRight: 16 },
  main: { flex: 1 },
}));
