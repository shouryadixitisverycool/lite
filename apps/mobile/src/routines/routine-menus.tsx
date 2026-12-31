import {
  MAX_TITLE_LENGTH,
  type RoutineFolderView,
  type RoutineSummary,
  type Uuid,
} from "@lite/core";
import { type ComponentProps, useEffect, useRef, useState } from "react";
import { View, type ViewInstance } from "react-native";
import { confirmAction } from "@/settings/confirm";
import { Button } from "@/ui/button";
import { Icon } from "@/ui/icon";
import { useLargeText, useTextScale } from "@/ui/large-text";
import { PillButton, RoundButton } from "@/ui/pill-button";
import { Popover, useBeside } from "@/ui/popover";
import { Pressable } from "@/ui/pressable";
import { TextField } from "@/ui/text-field";
import { Text, themedStyles } from "@/ui/theme";
import type { FolderResult, useRoutineActions } from "./actions";
import { FieldError } from "./components";
import { plural } from "./logic";

type Folder = Pick<RoutineFolderView, "id" | "name">;
/** Answers what's wrong with the name, or null. */
export type SaveName = (name: string) => Promise<string | null>;

/** The folders to pick from, with a check on the one it's in. */
export function FolderList({
  folders,
  folderId,
  disabled = false,
  onPick,
}: {
  folders: readonly Folder[];
  folderId: Uuid | null;
  disabled?: boolean;
  onPick: (id: Uuid | null) => void;
}) {
  const styles = useStyles();
  return (
    <View style={styles.list}>
      {[{ id: null, name: "No folder" }, ...folders].map((f) => {
        const on = f.id === folderId;
        return (
          <Pressable
            key={f.id ?? "none"}
            haptic="tick"
            feedback="dim"
            onPress={() => onPick(f.id)}
            disabled={disabled}
            accessibilityRole="button"
            accessibilityLabel={f.name}
            accessibilityState={{ disabled, selected: on }}
            style={[styles.line, disabled && styles.disabled]}
          >
            <Text style={[styles.lineText, on && styles.on]}>{f.name}</Text>
            {on && <Icon name="check" size="small" />}
          </Pressable>
        );
      })}
    </View>
  );
}

/** A folder's name, and the button that saves it. */
export function FolderName({
  initial = "",
  confirm,
  busy,
  onSave,
}: {
  initial?: string;
  confirm: string;
  busy: boolean;
  onSave: SaveName;
}) {
  const styles = useStyles();
  const [name, setName] = useState(initial);
  // With the name it's about, so it's gone once you type another.
  const [error, setError] = useState({ name: "", message: "" });
  const ready = name.trim() !== "" && !busy;
  const save = () => {
    if (ready)
      void onSave(name).then((message) =>
        setError({ name, message: message ?? "" }),
      );
  };
  return (
    <View style={styles.list}>
      <TextField
        value={name}
        onChangeText={setName}
        onClear={() => setName("")}
        placeholder="Folder name"
        accessibilityLabel="Folder name"
        autoFocus
        maxLength={MAX_TITLE_LENGTH}
        returnKeyType="done"
        onSubmitEditing={save}
      />
      {error.message !== "" && error.name === name && (
        <FieldError message={error.message} />
      )}
      <Button
        label={confirm}
        kind="primary"
        busy={busy}
        disabled={!ready}
        onPress={save}
      />
    </View>
  );
}

/** The editor's folders, and a new one, which turns the list into a field. */
export function FolderPicker({
  busy,
  onCreate,
  ...list
}: Omit<ComponentProps<typeof FolderList>, "disabled"> & {
  busy: boolean;
  onCreate: SaveName;
}) {
  const [naming, setNaming] = useState(false);
  if (naming)
    return <FolderName confirm="Create" busy={busy} onSave={onCreate} />;
  return (
    <>
      <FolderList {...list} disabled={busy} />
      <PillButton
        label="New folder"
        icon="add"
        disabled={busy}
        onPress={() => setNaming(true)}
      />
    </>
  );
}

/** What a routine's menu has in it. */
function RoutineMenu({
  name,
  folders,
  folderId,
  busy,
  onEdit,
  onDuplicate,
  onMove,
  onDelete,
}: {
  name: string;
  folders: readonly Folder[];
  folderId: Uuid | null;
  /** Another write is saving; a tap now would be dropped. */
  busy: boolean;
  onEdit: () => void;
  onDuplicate: () => void;
  onMove: (folderId: Uuid | null) => void;
  onDelete: () => void;
}) {
  const styles = useStyles();
  const large = useLargeText();
  const [moving, setMoving] = useState(false);
  return (
    <>
      <View style={[styles.row, large && styles.stacked]}>
        <PillButton
          label="Edit"
          accessibilityLabel={`Edit ${name}`}
          share={!large}
          haptic="none"
          disabled={busy}
          onPress={onEdit}
        />
        <PillButton
          label="Duplicate"
          accessibilityLabel={`Duplicate ${name}`}
          share={!large}
          haptic="none"
          disabled={busy}
          onPress={onDuplicate}
        />
      </View>
      <View style={styles.row}>
        <View style={styles.grow}>
          <PillButton
            label="Folder"
            value={folders.find((f) => f.id === folderId)?.name ?? "None"}
            expanded={moving}
            onPress={() => setMoving(!moving)}
          />
        </View>
        <RoundButton
          icon="delete"
          label={`Delete ${name}`}
          disabled={busy}
          onPress={onDelete}
        />
      </View>
      {moving && (
        <FolderList
          folders={folders}
          folderId={folderId}
          disabled={busy}
          onPick={onMove}
        />
      )}
    </>
  );
}

/** How wide a folder's menu is: the bin, its gap, and a pill that just fits "Rename". */
const folderMenuWidth = (textScale: number) => 72 + 112 * textScale;

/** What a folder's menu has in it. Renaming turns it into a field, which needs the wide card. */
function FolderMenu({
  name,
  naming,
  busy,
  onNaming,
  onRename,
  onDelete,
}: {
  name: string;
  naming: boolean;
  busy: boolean;
  onNaming: () => void;
  onRename: SaveName;
  onDelete: () => void;
}) {
  const styles = useStyles();
  if (naming)
    return (
      <FolderName initial={name} confirm="Save" busy={busy} onSave={onRename} />
    );
  return (
    <View style={styles.row}>
      <PillButton
        share
        label="Rename"
        accessibilityLabel={`Rename ${name} folder`}
        disabled={busy}
        onPress={onNaming}
      />
      <RoundButton
        icon="delete"
        label={`Delete ${name} folder`}
        disabled={busy}
        onPress={onDelete}
      />
    </View>
  );
}

type Menu =
  | { kind: "routine"; id: Uuid }
  | { kind: "folder"; id: Uuid; naming: boolean }
  | { kind: "newFolder" };

/**
 * The menus of routines and folders, and the card that names a new folder. Any
 * button can open one: give it the button, and put `card` anywhere on the page.
 * A menu follows the lists, and closes when its routine or folder goes.
 */
export function useRoutineMenus({
  routines,
  folders,
  actions,
  onEdit,
}: {
  /** The page's own, read again after each change. */
  routines: readonly RoutineSummary[];
  folders: readonly RoutineFolderView[];
  actions: ReturnType<typeof useRoutineActions>;
  onEdit: (id: Uuid) => void;
}) {
  // `seq` remounts what's in the card each time it opens.
  const [opened, setOpened] = useState<(Menu & { seq: number }) | null>(null);
  const seq = useRef(0);
  const { spot, open: openBeside, close } = useBeside();
  const textScale = useTextScale();
  const busy = actions.busy !== null;
  const now = {
    menu: opened,
    routine:
      opened?.kind === "routine" && routines.find((r) => r.id === opened.id),
    folder:
      opened?.kind === "folder" && folders.find((f) => f.id === opened.id),
  };
  const gone =
    (opened?.kind === "routine" && !now.routine) ||
    (opened?.kind === "folder" && !now.folder);
  // Another phone deleted it.
  useEffect(() => {
    if (!gone) return;
    close();
    setOpened(null);
  }, [gone, close]);
  // The card keeps what it showed while it fades away, also when that's gone.
  const last = useRef(now);
  if (spot && !gone) last.current = now;
  const { menu, routine, folder } = last.current;
  const open = (m: Menu, button: ViewInstance | null) => {
    seq.current += 1;
    setOpened({ ...m, seq: seq.current });
    openBeside(button);
  };
  /** Closes, or answers what's wrong with the name. You may have opened another menu while it saved. */
  const saved = async (from: number, saving: Promise<FolderResult>) => {
    const r = await saving;
    if (!r.ok) return r.message;
    if (seq.current === from) close();
    return null;
  };
  const deleteRoutine = async (r: RoutineSummary) => {
    close();
    const yes = await confirmAction({
      title: `Delete ${r.name}?`,
      message: "Workouts you did from it stay in your history.",
      confirm: "Delete",
      destructive: true,
    });
    if (yes) await actions.remove(r.id);
  };
  const deleteFolder = async (f: RoutineFolderView) => {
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
  };
  return {
    openRoutine: ({ id }: { id: Uuid }, button: ViewInstance | null) =>
      open({ kind: "routine", id }, button),
    openFolder: ({ id }: { id: Uuid }, button: ViewInstance | null) =>
      open({ kind: "folder", id, naming: false }, button),
    openNewFolder: (button: ViewInstance | null) =>
      open({ kind: "newFolder" }, button),
    card: (
      <Popover
        spot={gone ? null : spot}
        onClose={close}
        {...(menu?.kind === "folder" &&
          !menu.naming && { width: folderMenuWidth(textScale) })}
      >
        {menu && routine && (
          <RoutineMenu
            key={menu.seq}
            name={routine.name}
            folders={folders}
            folderId={routine.folderId}
            busy={busy}
            onEdit={() => {
              close();
              onEdit(routine.id);
            }}
            onDuplicate={() => {
              close();
              void actions.duplicate(routine.id);
            }}
            onMove={(folderId) => {
              close();
              if (folderId !== routine.folderId)
                void actions.move(routine.id, folderId);
            }}
            onDelete={() => void deleteRoutine(routine)}
          />
        )}
        {menu?.kind === "folder" && folder && (
          <FolderMenu
            key={menu.seq}
            name={folder.name}
            naming={menu.naming}
            busy={busy}
            onNaming={() => setOpened({ ...menu, naming: true })}
            onRename={(name) =>
              saved(menu.seq, actions.renameFolder(folder.id, name))
            }
            onDelete={() => void deleteFolder(folder)}
          />
        )}
        {menu?.kind === "newFolder" && (
          <FolderName
            key={menu.seq}
            confirm="Create"
            busy={busy}
            onSave={(name) => saved(menu.seq, actions.createFolder(name))}
          />
        )}
      </Popover>
    ),
  };
}

const useStyles = themedStyles(() => ({
  row: { flexDirection: "row", alignItems: "center", gap: 8 },
  stacked: { flexDirection: "column", alignItems: "stretch" },
  grow: { flex: 1, minWidth: 0 },
  list: { gap: 8 },
  line: {
    minHeight: 48,
    marginVertical: -4,
    paddingVertical: 8,
    paddingHorizontal: 16,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  lineText: { flex: 1 },
  disabled: { opacity: 0.35 },
  on: { fontWeight: "700" },
}));
