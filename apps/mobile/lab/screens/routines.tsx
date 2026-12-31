// A copy of src/app/routines/index.tsx with other menus. Only for trying them out: change the app's own file for anything else.
import {
  type RoutineFolderView,
  type RoutineSummary,
  resolveExerciseName,
  type Uuid,
} from "@lite/core";
import { useRouter } from "expo-router";
import { useCallback, useMemo, useRef, useState } from "react";
import { ActivityIndicator, RefreshControl, View } from "react-native";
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
import { exercisePreview, groupRoutines, plural } from "@/routines/logic";
import { useToday } from "@/routines/use-today";
import { routinesOn } from "@/routines/weekdays";
import { confirmAction } from "@/settings/confirm";
import { Button } from "@/ui/button";
import { Haptic } from "@/ui/haptic";
import { useLargeText, useTextScale } from "@/ui/large-text";
import { FailedRead } from "@/ui/message-page";
import { Pressable } from "@/ui/pressable";
import { ScreenTitle } from "@/ui/screen-title";
import { useTabRoom } from "@/ui/tab-room";
import { Text, themedStyles, useColors } from "@/ui/theme";
import {
  FolderRows,
  folderWidth,
  NameRow,
  RoutineRows,
} from "../menus/folders";
import { Pop } from "../menus/pop";

type SheetState =
  | { kind: "routine"; routine: RoutineSummary }
  | { kind: "folder"; folder: RoutineFolderView }
  | { kind: "newFolder" };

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

  // One sheet host. `seq` remounts its form each time it opens, and the last
  // content stays rendered while the sheet slides away.
  const [sheet, setSheet] = useState<(SheetState & { seq: number }) | null>(
    null,
  );
  const lastSheet = useRef<(SheetState & { seq: number }) | null>(null);
  const seq = useRef(0);
  const open = (s: SheetState) => {
    seq.current += 1;
    setSheet({ ...s, seq: seq.current });
  };
  const close = () => setSheet(null);
  // The `seq` of the folder menu whose name is a field.
  const [naming, setNaming] = useState<number | null>(null);
  const textScale = useTextScale();
  /** Closes, or says what's wrong. */
  const saved = (r: { ok: boolean; message?: string | null }) => {
    if (r.ok) close();
    return r.ok ? null : (r.message ?? null);
  };
  if (sheet) lastSheet.current = sheet;
  const shown = sheet ?? lastSheet.current;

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
  const edit = (id: Uuid) =>
    router.push({ pathname: "/routines/edit", params: { id } });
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
        onMore={tap(() => open({ kind: "routine", routine: r }))}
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
            onCreateFolder={() => open({ kind: "newFolder" })}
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
              <Button
                label="New folder"
                onPress={() => open({ kind: "newFolder" })}
              />
            </View>
            {groups.folders.map(({ folder, routines }) => {
              const isCollapsed = collapsed.has(folder.id);
              return (
                <DropSection key={folder.id} drag={drag} section={folder.id}>
                  <FolderHeader
                    folder={folder}
                    collapsed={isCollapsed}
                    onToggle={() => toggle(folder.id)}
                    onMore={() => open({ kind: "folder", folder })}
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
      <Pop
        visible={sheet !== null}
        onClose={close}
        {...(shown?.kind === "folder" &&
          naming !== shown.seq && { width: folderWidth(textScale) })}
      >
        {shown?.kind === "routine" && (
          <RoutineRows
            key={shown.seq}
            name={shown.routine.name}
            folders={data.folders}
            folderId={shown.routine.folderId}
            onEdit={() => {
              close();
              edit(shown.routine.id);
            }}
            onDuplicate={() => {
              close();
              void actions.duplicate(shown.routine.id);
            }}
            onMove={(folderId) => {
              close();
              if (folderId !== shown.routine.folderId)
                void actions.move(shown.routine.id, folderId);
            }}
            onDelete={async () => {
              const r = shown.routine;
              close();
              const yes = await confirmAction({
                title: `Delete ${r.name}?`,
                message: "Workouts you did from it stay in your history.",
                confirm: "Delete",
                destructive: true,
              });
              if (yes) await actions.remove(r.id);
            }}
          />
        )}
        {shown?.kind === "folder" && (
          <FolderRows
            key={shown.seq}
            name={shown.folder.name}
            naming={naming === shown.seq}
            onNaming={() => setNaming(shown.seq)}
            onRename={async (name) =>
              saved(await actions.renameFolder(shown.folder.id, name))
            }
            onDelete={async () => {
              const f = shown.folder;
              close();
              const yes = await confirmAction({
                title: `Delete ${f.name}?`,
                ...(f.routineCount > 0 && {
                  message: `Its ${plural(f.routineCount, "routine")} ${f.routineCount === 1 ? "moves" : "move"} to My routines.`,
                }),
                confirm: "Delete folder",
                destructive: true,
              });
              if (yes) await actions.deleteFolder(f.id);
            }}
          />
        )}
        {shown?.kind === "newFolder" && (
          <NameRow
            key={shown.seq}
            initial=""
            confirm="Create"
            onSave={async (name) => saved(await actions.createFolder(name))}
          />
        )}
      </Pop>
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
