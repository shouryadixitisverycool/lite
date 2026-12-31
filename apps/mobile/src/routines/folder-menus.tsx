import {
  MAX_TITLE_LENGTH,
  type RoutineFolderView,
  type Uuid,
} from "@lite/core";
import { type ComponentProps, useState } from "react";
import { View } from "react-native";
import { Button } from "@/ui/button";
import { Icon } from "@/ui/icon";
import { useLargeText } from "@/ui/large-text";
import { PillButton, RoundButton } from "@/ui/pill-button";
import { Pressable } from "@/ui/pressable";
import { TextField } from "@/ui/text-field";
import { Text, themedStyles } from "@/ui/theme";
import { FieldError } from "./components";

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
  const [error, setError] = useState<string | null>(null);
  const ready = name.trim() !== "" && !busy;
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
        onClear={() => {
          setName("");
          setError(null);
        }}
        placeholder="Folder name"
        accessibilityLabel="Folder name"
        autoFocus
        maxLength={MAX_TITLE_LENGTH}
        returnKeyType="done"
        onSubmitEditing={save}
      />
      {error !== null && <FieldError message={error} />}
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
export function RoutineMenu({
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
export const folderMenuWidth = (textScale: number) => 72 + 112 * textScale;

/** What a folder's menu has in it. Renaming turns it into a field, which needs the wide card. */
export function FolderMenu({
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
