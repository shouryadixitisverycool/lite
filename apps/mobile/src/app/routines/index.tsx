import {
  type RoutineFolderView,
  type RoutineSummary,
  resolveExerciseName,
  type Uuid,
} from "@lite/core";
import { Stack, useRouter } from "expo-router";
import { useCallback, useMemo, useRef, useState } from "react";
import { ActivityIndicator, RefreshControl, View } from "react-native";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { useAppStore } from "@/data/app-store";
import { useExerciseCatalog } from "@/exercises/use-exercise-catalog";
import { useRoutineActions } from "@/routines/actions";
import {
  ConfirmForm,
  EmptyRoutines,
  FolderHeader,
  NameForm,
  RoutineCard,
  SectionLabel,
  Sheet,
  SheetActions,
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
import { Button } from "@/ui/button";
import { Haptic } from "@/ui/haptic";
import { Pressable } from "@/ui/pressable";
import { useTabRoom } from "@/ui/tab-room";
import { Text, themedStyles, useColors } from "@/ui/theme";

type SheetState =
  | { kind: "routine"; routine: RoutineSummary }
  | { kind: "move"; routine: RoutineSummary }
  | { kind: "deleteRoutine"; routine: RoutineSummary }
  | { kind: "folder"; folder: RoutineFolderView }
  | { kind: "renameFolder"; folder: RoutineFolderView }
  | { kind: "deleteFolder"; folder: RoutineFolderView }
  | { kind: "newFolder" };

/**
 * The Routines tab: folders with their routines, then unfiled routines. Each
 * card starts a workout in one tap. Folders fold away, and their overflow button renames or
 * deletes them. Deleting a folder keeps its routines, unfiled. A long press on
 * a card drags it to another folder or back to My routines.
 */
export default function RoutinesScreen() {
  const styles = useStyles();
  const c = useColors();
  const room = useTabRoom();
  const app = useAppStore();
  const router = useRouter();
  const { data, error, refresh } = useRoutineList();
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
  const [nameError, setNameError] = useState<string | null>(null);
  const open = (s: SheetState) => {
    seq.current += 1;
    setNameError(null);
    setSheet({ ...s, seq: seq.current });
  };
  const close = () => setSheet(null);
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

  const header = <Stack.Screen options={{ title: "Routines" }} />;
  if (!data || !groups)
    return (
      <View style={styles.screen}>
        {header}
        {error === null ? (
          <ActivityIndicator
            color={c.primary}
            style={styles.loading}
            accessibilityLabel="Loading routines"
          />
        ) : (
          <View style={styles.errorBox} accessibilityRole="alert">
            <Text style={styles.errorTitle}>Couldn't load routines</Text>
            <Text style={styles.muted}>{error}</Text>
            <Button label="Try again" onPress={() => void refresh()} />
          </View>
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
            <View style={styles.topActions}>
              <View style={styles.grow}>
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
                    title={`My routines · ${groups.unfiled.length}`}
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
      <Sheet visible={sheet !== null} onClose={close}>
        {shown && (
          <SheetContent
            key={shown.seq}
            sheet={shown}
            folders={data.folders}
            busy={actions.busy !== null}
            nameError={nameError}
            onOpen={open}
            onClose={close}
            onEdit={(id) => {
              close();
              edit(id);
            }}
            onDuplicate={(id) => {
              close();
              void actions.duplicate(id);
            }}
            onMove={(id, folderId) => {
              close();
              void actions.move(id, folderId);
            }}
            onDeleteRoutine={async (id) => {
              if (await actions.remove(id)) close();
            }}
            onCreateFolder={async (name) => {
              setNameError(null);
              const r = await actions.createFolder(name);
              if (r.ok) close();
              else if (r.message !== null) setNameError(r.message);
            }}
            onRenameFolder={async (id, name) => {
              setNameError(null);
              const r = await actions.renameFolder(id, name);
              if (r.ok) close();
              else if (r.message !== null) setNameError(r.message);
            }}
            onDeleteFolder={async (id) => {
              if (await actions.deleteFolder(id)) close();
            }}
          />
        )}
      </Sheet>
    </GestureHandlerRootView>
  );
}

function SheetContent({
  sheet,
  folders,
  busy,
  nameError,
  onOpen,
  onClose,
  onEdit,
  onDuplicate,
  onMove,
  onDeleteRoutine,
  onCreateFolder,
  onRenameFolder,
  onDeleteFolder,
}: {
  sheet: SheetState;
  folders: readonly RoutineFolderView[];
  busy: boolean;
  nameError: string | null;
  onOpen: (s: SheetState) => void;
  onClose: () => void;
  onEdit: (id: Uuid) => void;
  onDuplicate: (id: Uuid) => void;
  onMove: (id: Uuid, folderId: Uuid | null) => void;
  onDeleteRoutine: (id: Uuid) => void;
  onCreateFolder: (name: string) => void;
  onRenameFolder: (id: Uuid, name: string) => void;
  onDeleteFolder: (id: Uuid) => void;
}) {
  switch (sheet.kind) {
    case "routine": {
      const r = sheet.routine;
      return (
        <SheetActions
          title={r.name}
          disabled={busy}
          onClose={onClose}
          actions={[
            {
              label: "Edit routine",
              haptic: "none",
              onPress: () => onEdit(r.id),
            },
            {
              label: "Duplicate",
              haptic: "none",
              onPress: () => onDuplicate(r.id),
            },
            {
              label: "Move to folder",
              onPress: () => onOpen({ kind: "move", routine: r }),
            },
            {
              label: "Delete routine",
              destructive: true,
              onPress: () => onOpen({ kind: "deleteRoutine", routine: r }),
            },
          ]}
        />
      );
    }
    case "move": {
      const r = sheet.routine;
      const to = (folderId: Uuid | null) => () =>
        folderId === r.folderId ? onClose() : onMove(r.id, folderId);
      return (
        <SheetActions
          title={`Move ${r.name}`}
          disabled={busy}
          onClose={onClose}
          actions={[
            {
              label: "No folder",
              selected: r.folderId === null,
              onPress: to(null),
            },
            ...folders.map((f) => ({
              key: f.id,
              label: f.name,
              selected: r.folderId === f.id,
              onPress: to(f.id),
            })),
          ]}
        />
      );
    }
    case "deleteRoutine":
      return (
        <ConfirmForm
          title={`Delete ${sheet.routine.name}?`}
          message="The routine goes from all your devices. Workouts you've already done from it stay in your history."
          confirmLabel="Delete"
          busy={busy}
          onConfirm={() => onDeleteRoutine(sheet.routine.id)}
          onClose={onClose}
        />
      );
    case "folder": {
      const f = sheet.folder;
      return (
        <SheetActions
          title={f.name}
          subtitle={plural(f.routineCount, "routine")}
          disabled={busy}
          onClose={onClose}
          actions={[
            {
              label: "Rename folder",
              onPress: () => onOpen({ kind: "renameFolder", folder: f }),
            },
            {
              label: "Delete folder",
              destructive: true,
              onPress: () => onOpen({ kind: "deleteFolder", folder: f }),
            },
          ]}
        />
      );
    }
    case "renameFolder":
      return (
        <NameForm
          title="Rename folder"
          initial={sheet.folder.name}
          confirmLabel="Save"
          busy={busy}
          error={nameError}
          onSubmit={(name) => onRenameFolder(sheet.folder.id, name)}
          onClose={onClose}
        />
      );
    case "deleteFolder": {
      const f = sheet.folder;
      return (
        <ConfirmForm
          title={`Delete ${f.name}?`}
          message={
            f.routineCount === 0
              ? "The folder is empty."
              : `Its ${plural(f.routineCount, "routine")} won't be deleted. ${f.routineCount === 1 ? "It moves" : "They move"} to My routines.`
          }
          confirmLabel="Delete folder"
          busy={busy}
          onConfirm={() => onDeleteFolder(f.id)}
          onClose={onClose}
        />
      );
    }
    case "newFolder":
      return (
        <NameForm
          title="New folder"
          initial=""
          confirmLabel="Create"
          busy={busy}
          error={nameError}
          onSubmit={onCreateFolder}
          onClose={onClose}
        />
      );
  }
}

const useStyles = themedStyles((c) => ({
  screen: { padding: 16, gap: 10, paddingBottom: 32 },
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
  errorBox: {
    borderRadius: 8,
    padding: 20,
    gap: 8,
    backgroundColor: c.surface,
    alignItems: "flex-start",
  },
  errorTitle: { fontSize: 18, fontWeight: "700" },
  muted: { fontSize: 14, color: c.muted },
}));
