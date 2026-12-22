import {
  MAX_TITLE_LENGTH,
  type RoutineFolderView,
  type RoutineSummary,
  type WeightUnit,
} from "@lite/core";
import { useState } from "react";
import { Pressable, View } from "react-native";
import { Glyph } from "@/iron/glyph";
import { Fault, Field, IconButton, Pad, Slide } from "@/iron/kit";
import { type PegSet, Pegs } from "@/iron/pegs";
import { Text, themedStyles, useColors } from "@/ui/theme";
import { routineCounts } from "./logic";

/**
 * One routine on the rack, drawn as the pile it will make. Pull it off to the
 * right, or press the bar, to start it. Tap the pile to change it.
 */
export function RoutineRow({
  routine,
  pegs,
  unit,
  starting,
  disabled,
  onOpen,
  onStart,
  onMore,
}: {
  routine: RoutineSummary;
  pegs: readonly (readonly PegSet[])[];
  unit: WeightUnit;
  starting: boolean;
  /** Another write is saving; a tap now would be dropped. */
  disabled: boolean;
  onOpen: () => void;
  onStart: () => void;
  onMore: () => void;
}) {
  const styles = useStyles();
  const c = useColors();
  return (
    <Slide
      right={{ glyph: "bar", label: `Start ${routine.name}`, onGo: onStart }}
      left={{ glyph: "more", label: `More for ${routine.name}`, onGo: onMore }}
    >
      <View style={styles.row}>
        <Pressable
          onPress={onOpen}
          onLongPress={onMore}
          accessibilityRole="button"
          accessibilityLabel={`${routine.name}, ${routineCounts(routine)}${routine.syncError ? ", not synced" : ""}`}
          accessibilityHint="Edits the routine"
          style={({ pressed }) => [styles.main, pressed && styles.sunk]}
        >
          <View style={styles.titleRow}>
            <Text style={styles.name} numberOfLines={1}>
              {routine.name}
            </Text>
            {routine.syncError && (
              <Glyph name="alert" size={20} color={c.error} />
            )}
          </View>
          <Pegs pegs={pegs} height={74} unit={unit} />
        </Pressable>
        <View style={styles.side}>
          <IconButton
            glyph="more"
            tone="muted"
            label={`More for ${routine.name}`}
            onPress={onMore}
          />
          <Pad
            kind="iron"
            glyph="bar"
            busy={starting}
            disabled={disabled && !starting}
            accessibilityLabel={`Start ${routine.name}`}
            onPress={onStart}
          />
        </View>
      </View>
      {/* The shelf it sits on. */}
      <View style={styles.shelf} />
    </Slide>
  );
}

/** A folder is a bay of the rack: tap to fold it away. */
export function FolderHeader({
  folder,
  collapsed,
  onToggle,
  onMore,
}: {
  folder: RoutineFolderView;
  collapsed: boolean;
  onToggle: () => void;
  onMore: () => void;
}) {
  const styles = useStyles();
  const c = useColors();
  return (
    <View style={styles.folder}>
      <Pressable
        onPress={onToggle}
        onLongPress={onMore}
        accessibilityRole="button"
        accessibilityLabel={`${folder.name} folder, ${folder.routineCount} ${folder.routineCount === 1 ? "routine" : "routines"}`}
        accessibilityState={{ expanded: !collapsed }}
        style={styles.folderMain}
      >
        <Glyph
          name={collapsed ? "next" : "down"}
          size={22}
          color={c.muted}
          weight={3}
        />
        <Text style={styles.folderName} numberOfLines={1}>
          {folder.name}
        </Text>
        {collapsed && <Text style={styles.count}>{folder.routineCount}</Text>}
      </Pressable>
      <IconButton
        glyph="more"
        tone="muted"
        label={`More for ${folder.name} folder`}
        onPress={onMore}
      />
    </View>
  );
}

/** Asks for one name, for a new or renamed folder. */
export function NameForm({
  initial,
  busy,
  error,
  onSubmit,
}: {
  initial: string;
  busy: boolean;
  error: string | null;
  onSubmit: (name: string) => void;
}) {
  const [name, setName] = useState(initial);
  // The error is about the name that was sent; editing it clears the message.
  const [sent, setSent] = useState<string | null>(null);
  const ready = name.trim().length > 0 && !busy;
  const submit = () => {
    if (!ready) return;
    setSent(name);
    onSubmit(name);
  };
  return (
    <>
      <Field
        large
        label="Folder"
        accessibilityLabel="Folder name"
        value={name}
        onChangeText={setName}
        onClear={() => setName("")}
        autoFocus
        maxLength={MAX_TITLE_LENGTH}
        returnKeyType="done"
        onSubmitEditing={submit}
      />
      {error !== null && sent === name && <Fault>{error}</Fault>}
      <Pad
        kind="iron"
        glyph="check"
        accessibilityLabel="Save"
        busy={busy}
        disabled={!ready}
        onPress={submit}
      />
    </>
  );
}

const useStyles = themedStyles((c) => ({
  row: {
    flexDirection: "row",
    alignItems: "flex-end",
    gap: 10,
    paddingTop: 10,
    paddingBottom: 6,
    backgroundColor: c.background,
  },
  main: { flex: 1, gap: 8 },
  sunk: { opacity: 0.7 },
  titleRow: { flexDirection: "row", alignItems: "center", gap: 8 },
  name: { flexShrink: 1, fontSize: 30, lineHeight: 34, fontWeight: "800" },
  side: { alignItems: "flex-end", gap: 4 },
  shelf: { height: 8, borderRadius: 2, backgroundColor: c.well },
  folder: { flexDirection: "row", alignItems: "center", marginTop: 16 },
  folderMain: {
    flex: 1,
    minHeight: 48,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  folderName: { flexShrink: 1, fontSize: 24, color: c.muted },
  count: { fontSize: 24, color: c.muted },
}));
