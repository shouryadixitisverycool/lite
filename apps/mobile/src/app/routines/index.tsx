import {
  type RoutineSummary,
  resolveExerciseName,
  type Uuid,
} from "@lite/core";
import { useRouter } from "expo-router";
import { useCallback, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  RefreshControl,
  View,
  type ViewInstance,
} from "react-native";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { useAppStore } from "@/data/app-store";
import { useExerciseCatalog } from "@/exercises/use-exercise-catalog";
import { useRoutineActions } from "@/routines/actions";
import {
  EmptyRoutines,
  FolderHeader,
  RoutineCard,
  SectionLabel,
} from "@/routines/components";
import { useRoutineList } from "@/routines/data";
import { type SectionKey, UNFILED } from "@/routines/drag";
import {
  DraggableCard,
  DragScrollView,
  DropSection,
  useRoutineDrag,
} from "@/routines/drag-list";
import { exercisePreview, groupRoutines } from "@/routines/logic";
import { useRoutineMenus } from "@/routines/routine-menus";
import { useToday } from "@/routines/use-today";
import { routinesOn } from "@/routines/weekdays";
import { Button } from "@/ui/button";
import { Haptic } from "@/ui/haptic";
import { useLargeText } from "@/ui/large-text";
import { FailedRead } from "@/ui/message-page";
import { Pressable } from "@/ui/pressable";
import { ScreenTitle } from "@/ui/screen-title";
import { useTabRoom } from "@/ui/tab-room";
import { Text, themedStyles, useColors } from "@/ui/theme";

/**
 * The Routines tab: folders with their routines, then unfiled routines. Each
 * card starts a workout in one tap. Folders fold away, and their overflow button renames or
 * deletes them. Deleting a folder keeps its routines, unfiled. A long press on
 * a card drags it to another folder or back to My routines.
 */
export default function RoutinesScreen() {
  const styles = useStyles();
  const large = useLargeText();
  const c = useColors();
  const room = useTabRoom();
  const app = useAppStore();
  const router = useRouter();
  const { data, failed, refresh } = useRoutineList();
  const catalog = useExerciseCatalog();
  const today = useToday();
  const actions = useRoutineActions(refresh);
  const drag = useRoutineDrag(data, actions.move, room);
  const [collapsed, setCollapsed] = useState<ReadonlySet<Uuid>>(new Set());
  const [refreshing, setRefreshing] = useState(false);

  const edit = (id: Uuid) =>
    router.push({ pathname: "/routines/edit", params: { id } });
  const menus = useRoutineMenus({
    routines: data?.routines ?? [],
    folders: data?.folders ?? [],
    actions,
    onEdit: edit,
  });
  const newFolder = useRef<ViewInstance>(null);

  const names = useMemo(
    () => new Map(catalog.items.map((e) => [e.id, e.name])),
    [catalog.items],
  );
  const nameOf = useCallback(
    (id: Uuid) => names.get(id) ?? resolveExerciseName(id) ?? undefined,
    [names],
  );
  const groups = useMemo(() => (data ? groupRoutines(data) : null), [data]);
  const planned = useMemo(
    () => new Set(data ? routinesOn(data, today).map((r) => r.id) : []),
    [data, today],
  );
  const listContentStyle = useMemo(
    () => [styles.screen, room > 0 && { paddingBottom: room }],
    [styles.screen, room],
  );

  const onRefresh = () => {
    Haptic.tick();
    setRefreshing(true);
    void app.sync.engine
      .requestCycle("manual_refresh")
      .then(refresh)
      .finally(() => setRefreshing(false));
  };
  const newRoutine = (folderId?: Uuid) =>
    router.push(
      folderId
        ? { pathname: "/routines/edit", params: { folderId } }
        : "/routines/edit",
    );
  const toggle = (id: Uuid) =>
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (!next.delete(id)) next.add(id);
      return next;
    });

  const header = <ScreenTitle title="Routines" />;
  if (!data || !groups)
    return (
      <View style={styles.screen}>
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

  // On the web, letting go of a card also clicks what's under the pointer.
  const tap = (fn: () => void) => () => {
    if (!drag.justDragged()) fn();
  };
  // `section` is where it's listed. A routine whose folder is gone is under My routines.
  const card = (section: SectionKey) => (r: RoutineSummary) => (
    <DraggableCard
      key={r.id}
      drag={drag}
      id={r.id}
      section={section}
      // With no folders there's nowhere to take it.
      enabled={data.folders.length > 0 && actions.busy === null}
    >
      <RoutineCard
        routine={r}
        today={today}
        planned={planned.has(r.id)}
        preview={exercisePreview(r.exerciseIds, nameOf)}
        starting={actions.busy?.kind === "start" && actions.busy.id === r.id}
        startDisabled={actions.busy !== null}
        onOpen={tap(() => edit(r.id))}
        onStart={tap(() => void actions.start(r))}
        onMore={(button) => {
          if (!drag.justDragged()) menus.openRoutine(r, button);
        }}
      />
    </DraggableCard>
  );
  const empty = data.routines.length === 0 && data.folders.length === 0;

  return (
    <GestureHandlerRootView>
      {header}
      <DragScrollView
        drag={drag}
        contentContainerStyle={listContentStyle}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={onRefresh}
            tintColor={c.primary}
            colors={[c.primary]}
          />
        }
      >
        {empty ? (
          <EmptyRoutines
            onCreate={() => newRoutine()}
            onCreateFolder={menus.openNewFolder}
          />
        ) : (
          <>
            <View style={[styles.topActions, large && styles.stacked]}>
              <View style={!large && styles.grow}>
                <Button
                  haptic="none"
                  label="New routine"
                  onPress={() => newRoutine()}
                />
              </View>
              <View ref={newFolder} collapsable={false}>
                <Button
                  label="New folder"
                  onPress={() => menus.openNewFolder(newFolder.current)}
                />
              </View>
            </View>
            {groups.folders.map(({ folder, routines }) => {
              const isCollapsed = collapsed.has(folder.id);
              return (
                <DropSection key={folder.id} drag={drag} section={folder.id}>
                  <FolderHeader
                    folder={folder}
                    collapsed={isCollapsed}
                    onToggle={() => toggle(folder.id)}
                    onMore={(button) => menus.openFolder(folder, button)}
                  />
                  {!isCollapsed &&
                    (routines.length > 0 ? (
                      routines.map(card(folder.id))
                    ) : (
                      <Pressable
                        onPress={() => newRoutine(folder.id)}
                        accessibilityRole="button"
                        accessibilityLabel={`New routine in ${folder.name}`}
                        style={styles.emptyFolder}
                      >
                        <Text style={styles.emptyFolderText}>
                          Empty folder. Add a routine
                        </Text>
                      </Pressable>
                    ))}
                </DropSection>
              );
            })}
            {/* While a card is up, My routines is there to drop on even with none in it. */}
            {(groups.unfiled.length > 0 || drag.lifted !== null) && (
              <DropSection drag={drag} section={UNFILED}>
                {groups.folders.length > 0 && (
                  <SectionLabel
                    title={`My routines ${groups.unfiled.length}`}
                  />
                )}
                {groups.unfiled.length > 0 ? (
                  groups.unfiled.map(card(UNFILED))
                ) : (
                  <View style={styles.emptyFolder}>
                    <Text style={styles.emptyFolderText}>
                      Drop here to take it out of its folder
                    </Text>
                  </View>
                )}
              </DropSection>
            )}
          </>
        )}
      </DragScrollView>
      {menus.card}
    </GestureHandlerRootView>
  );
}

const useStyles = themedStyles((c) => ({
  screen: { padding: 16, gap: 10, paddingBottom: 32 },
  stacked: { flexDirection: "column" },
  topActions: { flexDirection: "row", gap: 8 },
  grow: { flex: 1 },
  emptyFolder: {
    minHeight: 52,
    borderRadius: 8,
    borderWidth: 1.5,
    borderStyle: "dashed",
    borderColor: c.secondary,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 16,
  },
  emptyFolderText: { fontSize: 14, fontWeight: "600", color: c.muted },
  loading: { marginTop: 48 },
  muted: { fontSize: 14, color: c.muted },
}));
