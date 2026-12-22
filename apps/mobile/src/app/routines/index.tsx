import type { RoutineFolderView, RoutineSummary, Uuid } from "@lite/core";
import { useRouter } from "expo-router";
import { useMemo, useRef, useState } from "react";
import { RefreshControl, View } from "react-native";
import { useAppStore } from "@/data/app-store";
import { IconButton, Pad, Screen, Waiting } from "@/iron/kit";
import { Missing } from "@/iron/missing";
import { Choice, Sheet } from "@/iron/sheet";
import { useStage } from "@/iron/use-stage";
import { useRoutineActions } from "@/routines/actions";
import { FolderHeader, NameForm, RoutineRow } from "@/routines/components";
import { useRoutineList } from "@/routines/data";
import { groupRoutines } from "@/routines/logic";
import { confirmAction } from "@/settings/confirm";
import { Haptic } from "@/ui/haptic";
import { themedStyles, useColors } from "@/ui/theme";

type SheetState =
  | { kind: "routine"; routine: RoutineSummary }
  | { kind: "move"; routine: RoutineSummary }
  | { kind: "folder"; folder: RoutineFolderView }
  | { kind: "renameFolder"; folder: RoutineFolderView }
  | { kind: "newFolder" };

/**
 * The rack. Every routine stands on its shelf as the pile it will make, so
 * you pick a session by its shape. Folders are bays. Deleting a folder keeps
 * its routines.
 */
export default function RoutinesScreen() {
  const styles = useStyles();
  const c = useColors();
  const app = useAppStore();
  const router = useRouter();
  useStage();
  const { data, error, refresh } = useRoutineList();
  const actions = useRoutineActions(refresh);
  const [collapsed, setCollapsed] = useState<ReadonlySet<Uuid>>(new Set());
  const [refreshing, setRefreshing] = useState(false);
  const [sheet, setSheet] = useState<SheetState | null>(null);
  // Kept while the sheet slides away.
  const last = useRef<SheetState | null>(null);
  if (sheet) last.current = sheet;
  const shown = sheet ?? last.current;
  const [nameError, setNameError] = useState<string | null>(null);
  const open = (s: SheetState) => {
    setNameError(null);
    setSheet(s);
  };
  const close = () => setSheet(null);
  const groups = useMemo(() => (data ? groupRoutines(data) : null), [data]);

  const onRefresh = () => {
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
  const toggle = (id: Uuid) => {
    Haptic.click();
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  };
  const removeRoutine = async (r: RoutineSummary) => {
    close();
    if (
      await confirmAction({
        title: `Delete ${r.name}?`,
        confirm: "Delete",
        destructive: true,
      })
    )
      void actions.remove(r.id);
  };
  const removeFolder = async (f: RoutineFolderView) => {
    close();
    if (
      await confirmAction({
        title: `Delete ${f.name}?`,
        ...(f.routineCount > 0 && { message: "Its routines stay." }),
        confirm: "Delete",
        destructive: true,
      })
    )
      void actions.deleteFolder(f.id);
  };
  const named = async (run: () => ReturnType<typeof actions.createFolder>) => {
    setNameError(null);
    const r = await run();
    if (r.ok) close();
    else if (r.message !== null) setNameError(r.message);
  };

  if (!data || !groups)
    return (
      <Screen title="Routines">
        {error === null ? (
          <Waiting label="Loading routines" />
        ) : (
          <Missing
            bare="rack"
            title="Couldn't load routines"
            detail={error}
            action="Try again"
            onAction={() => void refresh()}
          />
        )}
      </Screen>
    );

  const row = (r: RoutineSummary) => (
    <RoutineRow
      key={r.id}
      routine={r}
      pegs={data.pegs[r.id] ?? []}
      unit={app.weightUnit}
      starting={actions.busy?.kind === "start" && actions.busy.id === r.id}
      disabled={actions.busy !== null}
      onOpen={() => edit(r.id)}
      onStart={() => void actions.start(r)}
      onMore={() => open({ kind: "routine", routine: r })}
    />
  );
  const empty = data.routines.length === 0 && data.folders.length === 0;

  return (
    <Screen
      title="Routines"
      right={
        <>
          <IconButton
            glyph="folder"
            label="New folder"
            onPress={() => open({ kind: "newFolder" })}
          />
          <IconButton
            glyph="plus"
            label="New routine"
            onPress={() => newRoutine()}
          />
        </>
      }
      {...(!empty && {
        scroll: {
          refreshControl: (
            <RefreshControl
              refreshing={refreshing}
              onRefresh={onRefresh}
              tintColor={c.text}
              colors={[c.text]}
            />
          ),
          contentContainerStyle: styles.list,
        },
      })}
    >
      {empty ? (
        <Missing
          bare="rack"
          title="Empty rack"
          action="New routine"
          onAction={() => newRoutine()}
        />
      ) : (
        <>
          {groups.unfiled.map(row)}
          {groups.folders.map(({ folder, routines }) => {
            const folded = collapsed.has(folder.id);
            return (
              <View key={folder.id}>
                <FolderHeader
                  folder={folder}
                  collapsed={folded}
                  onToggle={() => toggle(folder.id)}
                  onMore={() => open({ kind: "folder", folder })}
                />
                {!folded && routines.map(row)}
                {!folded && routines.length === 0 && (
                  <Pad
                    glyph="plus"
                    accessibilityLabel={`New routine in ${folder.name}`}
                    onPress={() => newRoutine(folder.id)}
                  />
                )}
              </View>
            );
          })}
        </>
      )}
      <Sheet
        visible={sheet !== null}
        onClose={close}
        title={
          shown?.kind === "routine" || shown?.kind === "move"
            ? shown.routine.name
            : shown?.kind === "folder"
              ? shown.folder.name
              : undefined
        }
      >
        {shown?.kind === "routine" && (
          <>
            <Choice
              glyph="edit"
              label="Edit"
              onPress={() => {
                close();
                edit(shown.routine.id);
              }}
            />
            <Choice
              glyph="copy"
              label="Duplicate"
              onPress={() => {
                close();
                void actions.duplicate(shown.routine.id);
              }}
            />
            {data.folders.length > 0 && (
              <Choice
                glyph="folder"
                label="Move"
                onPress={() => open({ kind: "move", routine: shown.routine })}
              />
            )}
            <Choice
              glyph="trash"
              label="Delete"
              danger
              onPress={() => void removeRoutine(shown.routine)}
            />
          </>
        )}
        {shown?.kind === "move" &&
          [null, ...data.folders].map((f) => {
            const id = f?.id ?? null;
            const on = shown.routine.folderId === id;
            return (
              <Choice
                key={id ?? "none"}
                glyph={f ? "folder" : "rack"}
                label={f?.name ?? "No folder"}
                selected={on}
                onPress={() => {
                  close();
                  if (!on) void actions.move(shown.routine.id, id);
                }}
              />
            );
          })}
        {shown?.kind === "folder" && (
          <>
            <Choice
              glyph="edit"
              label="Rename"
              onPress={() =>
                open({ kind: "renameFolder", folder: shown.folder })
              }
            />
            <Choice
              glyph="trash"
              label="Delete"
              danger
              onPress={() => void removeFolder(shown.folder)}
            />
          </>
        )}
        {sheet !== null && shown?.kind === "renameFolder" && (
          <NameForm
            initial={shown.folder.name}
            busy={actions.busy !== null}
            error={nameError}
            onSubmit={(name) =>
              void named(() => actions.renameFolder(shown.folder.id, name))
            }
          />
        )}
        {sheet !== null && shown?.kind === "newFolder" && (
          <NameForm
            initial=""
            busy={actions.busy !== null}
            error={nameError}
            onSubmit={(name) => void named(() => actions.createFolder(name))}
          />
        )}
      </Sheet>
    </Screen>
  );
}

const useStyles = themedStyles(() => ({ list: { gap: 10 } }));
