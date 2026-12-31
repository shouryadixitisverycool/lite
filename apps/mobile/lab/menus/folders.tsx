// The menus of the Routines page: a routine's, a folder's, and the list of folders the editor has too.
import type { RoutineFolderView } from "@lite/core";
import { useState } from "react";
import { View } from "react-native";
import { FieldError } from "@/routines/components";
import { Button } from "@/ui/button";
import { Icon } from "@/ui/icon";
import { useLargeText } from "@/ui/large-text";
import { PillButton, RoundButton } from "@/ui/pill-button";
import { Pressable } from "@/ui/pressable";
import { TextField } from "@/ui/text-field";
import { Text, themedStyles } from "@/ui/theme";

type Folder = Pick<RoutineFolderView, "id" | "name">;
/** Null once it's saved, or what's wrong. */
export type SaveName = (name: string) => Promise<string | null>;

/** The folders to pick from, with a check on the one it's in. */
export function FolderList({
  folders,
  folderId,
  onPick,
}: {
  folders: readonly Folder[];
  folderId: string | null;
  onPick: (id: string | null) => void;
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
            accessibilityRole="button"
            accessibilityLabel={f.name}
            accessibilityState={{ selected: on }}
            style={styles.line}
          >
            <Text style={[styles.lineText, on && styles.on]}>{f.name}</Text>
            {on && <Icon name="check" size="small" />}
          </Pressable>
        );
      })}
    </View>
  );
}

/** A folder's name and the button that saves it. */
export function NameRow({
  initial,
  confirm,
  onSave,
}: {
  initial: string;
  confirm: string;
  onSave: SaveName;
}) {
  const styles = useStyles();
  const [name, setName] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const ready = name.trim() !== "";
  const save = () => {
    if (ready) void onSave(name).then(setError);
  };
  return (
    <View style={styles.list}>
      <TextField
        value={name}
        onChangeText={(text) => {
          setName(text);
          setError(null);
        }}
        onClear={() => setName("")}
        placeholder="Folder name"
        accessibilityLabel="Folder name"
        autoFocus
        returnKeyType="done"
        onSubmitEditing={save}
      />
      {error !== null && <FieldError message={error} />}
      <Button label={confirm} kind="primary" disabled={!ready} onPress={save} />
    </View>
  );
}

export function RoutineRows({
  name,
  folders,
  folderId,
  onEdit,
  onDuplicate,
  onMove,
  onDelete,
}: {
  name: string;
  folders: readonly Folder[];
  folderId: string | null;
  onEdit: () => void;
  onDuplicate: () => void;
  onMove: (folderId: string | null) => void;
  onDelete: () => void;
}) {
  const styles = useStyles();
  const large = useLargeText();
  const [moving, setMoving] = useState(false);
  const folder = folders.find((f) => f.id === folderId)?.name ?? "None";
  return (
    <>
      <View style={[styles.row, large && styles.stacked]}>
        <PillButton
          label="Edit"
          share={!large}
          haptic="none"
          onPress={onEdit}
        />
        <PillButton
          label="Duplicate"
          share={!large}
          haptic="none"
          onPress={onDuplicate}
        />
      </View>
      <View style={styles.row}>
        <View style={styles.grow}>
          <PillButton
            label="Folder"
            value={folder}
            expanded={moving}
            onPress={() => setMoving(!moving)}
          />
        </View>
        <RoundButton
          icon="delete"
          label={`Delete ${name}`}
          onPress={onDelete}
        />
      </View>
      {moving && (
        <FolderList folders={folders} folderId={folderId} onPick={onMove} />
      )}
    </>
  );
}

/** The bin, its gap, and a pill that only just fits its word. */
export const folderWidth = (textScale: number) => 72 + 112 * textScale;

export function FolderRows({
  name,
  naming,
  onNaming,
  onRename,
  onDelete,
}: {
  name: string;
  /** Whether the name is a field now, which needs the wide card. */
  naming: boolean;
  onNaming: () => void;
  onRename: SaveName;
  onDelete: () => void;
}) {
  const styles = useStyles();
  if (naming)
    return <NameRow initial={name} confirm="Save" onSave={onRename} />;
  return (
    <View style={styles.row}>
      <PillButton share label="Rename" onPress={onNaming} />
      <RoundButton
        icon="delete"
        label={`Delete ${name} folder`}
        onPress={onDelete}
      />
    </View>
  );
}

/** The editor's: every folder, and a new one. */
export function FolderPicker({
  onCreate,
  ...list
}: Parameters<typeof FolderList>[0] & { onCreate: SaveName }) {
  const [naming, setNaming] = useState(false);
  if (naming) return <NameRow initial="" confirm="Create" onSave={onCreate} />;
  return (
    <>
      <FolderList {...list} />
      <PillButton
        label="New folder"
        icon="add"
        onPress={() => setNaming(true)}
      />
    </>
  );
}

const useStyles = themedStyles(() => ({
  row: { flexDirection: "row", alignItems: "center", gap: 8 },
  stacked: { flexDirection: "column", alignItems: "stretch" },
  grow: { flex: 1, minWidth: 0 },
  list: { gap: 8 },
  line: {
    minHeight: 48,
    marginVertical: -4,
    paddingHorizontal: 16,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  lineText: { flex: 1 },
  on: { fontWeight: "700" },
}));
