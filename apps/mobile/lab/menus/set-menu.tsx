// A set's menu, and the one that adds a set of another kind. Both take the lines the app's own sheet has.
import type { ReactNode } from "react";
import { View } from "react-native";
import { useLargeText, useTextScale } from "@/ui/large-text";
import { PillButton, RoundButton } from "@/ui/pill-button";
import { Pressable } from "@/ui/pressable";
import { Text, themedStyles } from "@/ui/theme";
import { pillColor } from "@/ui/themes";
import { BinButton } from "./bin";
import { Pop } from "./pop";
import { MenuSheet } from "./sheet";

interface Line {
  label: string;
  hint?: string | undefined;
  mark?: ReactNode;
  selected?: boolean;
  danger?: boolean;
  destructive?: boolean;
  onPress: () => void;
}
export interface SetMenuProps {
  visible: boolean;
  title: string;
  subtitle?: string | null;
  actions: readonly Line[];
  onClose: () => void;
}

/** Only the types have a hint. */
const sort = (actions: readonly Line[]) => ({
  types: actions.filter((a) => a.hint !== undefined),
  bin: actions.find((a) => a.danger || a.destructive),
  more: actions.filter(
    (a) => a.hint === undefined && !a.danger && !a.destructive,
  ),
});
const short = (label: string) => (label === "Drop set" ? "Drop" : label);
/** What you add closes the menu. Changing the type leaves it open, so you see what it did. */
const pick = (a: Line, onClose: () => void) => () => {
  if (a.selected === undefined) onClose();
  a.onPress();
};

/** Beside the set. */
export function SetCard({ visible, title, actions, onClose }: SetMenuProps) {
  const styles = useStyles();
  const scale = useTextScale();
  const large = useLargeText();
  const { types, bin, more } = sort(actions);
  const now = types.find((t) => t.selected);
  return (
    <Pop visible={visible} onClose={onClose}>
      {!bin && (
        <Text role="small" style={styles.cardTitle} accessibilityRole="header">
          {title}
        </Text>
      )}
      <View
        style={styles.track}
        accessibilityRole="tablist"
        accessibilityLabel={title}
      >
        {types.map((t) => (
          <Pressable
            key={t.label}
            haptic="tick"
            feedback="dim"
            onPress={pick(t, onClose)}
            accessibilityRole={t.selected === undefined ? "button" : "tab"}
            accessibilityLabel={t.label}
            accessibilityHint={t.hint}
            accessibilityState={{ selected: t.selected === true }}
            style={[
              styles.type,
              large ? styles.typeHalf : { minWidth: 62 * scale },
              t.selected && styles.typeOn,
            ]}
          >
            <View style={styles.mark}>{t.mark}</View>
            <Text style={styles.typeText} numberOfLines={1}>
              {short(t.label)}
            </Text>
          </Pressable>
        ))}
      </View>
      {now?.hint && (
        <Text role="small" style={styles.hint} accessibilityLiveRegion="polite">
          {now.hint}
        </Text>
      )}
      {bin && (
        <View style={styles.foot}>
          {more.map((a) => (
            <PillButton
              key={a.label}
              share
              label={a.label}
              {...(a.label === "Add drop" && { icon: "add" as const })}
              accessibilityLabel={a.label}
              onPress={() => {
                onClose();
                a.onPress();
              }}
            />
          ))}
          <RoundButton
            icon="delete"
            label={bin.label}
            onPress={() => {
              onClose();
              bin.onPress();
            }}
          />
        </View>
      )}
    </Pop>
  );
}

/** From the bottom, with room to say what each type is. */
export function SetSheet({
  visible,
  title,
  subtitle,
  actions,
  onClose,
}: SetMenuProps) {
  const styles = useStyles();
  const large = useLargeText();
  const { types, bin, more } = sort(actions);
  return (
    <MenuSheet visible={visible} onClose={onClose}>
      <View style={styles.sheetTitle}>
        <Text role="title" accessibilityRole="header">
          {title}
        </Text>
        {subtitle ? <Text role="small">{subtitle}</Text> : null}
      </View>
      <View style={styles.tiles}>
        {types.map((t) => (
          <Pressable
            key={t.label}
            haptic="tick"
            onPress={pick(t, onClose)}
            accessibilityRole="button"
            accessibilityLabel={t.label}
            accessibilityHint={t.hint}
            accessibilityState={{ selected: t.selected === true }}
            style={[
              styles.tile,
              large && styles.tileWide,
              t.selected && styles.tileOn,
            ]}
          >
            <View style={styles.tileHead}>
              <Text style={styles.tileText}>{t.label}</Text>
              <View>{t.mark}</View>
            </View>
            <Text role="small">{t.hint}</Text>
          </Pressable>
        ))}
      </View>
      {bin && (
        <View style={styles.foot}>
          {more.map((a) => (
            <Pressable
              key={a.label}
              haptic="tap"
              onPress={() => {
                onClose();
                a.onPress();
              }}
              accessibilityRole="button"
              accessibilityLabel={a.label}
              style={styles.big}
            >
              <Text style={styles.bigText}>{a.label}</Text>
            </Pressable>
          ))}
          <BinButton
            spoken={bin.label}
            onPress={() => {
              onClose();
              bin.onPress();
            }}
          />
        </View>
      )}
    </MenuSheet>
  );
}

const useStyles = themedStyles((c, dark) => ({
  cardTitle: { paddingHorizontal: 8, paddingTop: 2 },
  track: {
    flexDirection: "row",
    flexWrap: "wrap",
    padding: 3,
    borderRadius: 20,
    backgroundColor: c.secondary,
  },
  type: {
    flexGrow: 1,
    flexBasis: 0,
    minHeight: 60,
    paddingVertical: 6,
    borderRadius: 17,
    alignItems: "center",
    justifyContent: "center",
    gap: 2,
  },
  typeHalf: { flexBasis: "45%", minWidth: "45%" },
  typeOn: { backgroundColor: pillColor(c, dark) },
  mark: { minHeight: 24, justifyContent: "center" },
  typeText: { fontSize: 14, fontWeight: "600" },
  hint: { paddingHorizontal: 8, paddingBottom: 2 },
  foot: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "flex-end",
    gap: 8,
  },
  sheetTitle: { gap: 2 },
  tiles: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  tile: {
    flexGrow: 1,
    flexBasis: "45%",
    minHeight: 96,
    padding: 14,
    gap: 4,
    borderRadius: 24,
    borderWidth: 2,
    borderColor: "transparent",
    backgroundColor: c.background,
  },
  tileWide: { flexBasis: "100%", minHeight: 0 },
  tileOn: { borderColor: c.text },
  tileHead: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  tileText: { flexShrink: 1, fontWeight: "700" },
  big: {
    flex: 1,
    minHeight: 56,
    paddingHorizontal: 16,
    paddingVertical: 8,
    borderRadius: 28,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: c.secondary,
  },
  bigText: { fontWeight: "600", textAlign: "center" },
}));
