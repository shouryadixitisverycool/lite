import type { ReactNode } from "react";
import { Modal, Pressable, ScrollView, View } from "react-native";
import Animated, { FadeInDown, ReduceMotion } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Haptic } from "@/ui/haptic";
import { Text, themedStyles, useColors } from "@/ui/theme";
import { Glyph, type GlyphName } from "./glyph";

export interface Choice {
  key?: string;
  glyph?: GlyphName;
  /** One or two words. It sits under the glyph. */
  label: string;
  /** Big text in place of a glyph, like "1:30" or "W". */
  mark?: string;
  onPress: () => void;
  selected?: boolean;
  disabled?: boolean;
  danger?: boolean;
  a11y?: string;
}

/**
 * Choices as a grid of tiles at the thumb. Picking one closes it first, so
 * the choice can open something else.
 */
export function Menu({
  open,
  title,
  rows,
  onClose,
  children,
}: {
  open: boolean;
  title: string;
  /** Each row is its own group. */
  rows: readonly (readonly Choice[])[];
  onClose: () => void;
  children?: ReactNode;
}) {
  const styles = useStyles();
  const c = useColors();
  const { bottom } = useSafeAreaInsets();
  if (!open) return null;
  return (
    <Modal
      visible
      transparent
      animationType="fade"
      onRequestClose={onClose}
      statusBarTranslucent
      navigationBarTranslucent
    >
      <View style={styles.root}>
        <Pressable
          style={styles.air}
          onPress={onClose}
          accessibilityRole="button"
          accessibilityLabel="Close"
        />
        <Animated.View
          entering={FadeInDown.duration(180).reduceMotion(ReduceMotion.System)}
          style={[styles.sheet, { paddingBottom: 18 + bottom }]}
          accessibilityViewIsModal
        >
          <Text
            style={styles.title}
            numberOfLines={1}
            accessibilityRole="header"
          >
            {title}
          </Text>
          <ScrollView
            bounces={false}
            contentContainerStyle={styles.rows}
            keyboardShouldPersistTaps="handled"
          >
            {rows.map((row) => (
              <View
                key={row[0]?.key ?? row[0]?.label ?? "row"}
                style={styles.row}
              >
                {row.map((o) => (
                  <Pressable
                    key={o.key ?? o.label}
                    disabled={o.disabled}
                    onPress={() => {
                      Haptic.click();
                      onClose();
                      o.onPress();
                    }}
                    accessibilityRole="button"
                    accessibilityLabel={o.a11y ?? o.label}
                    accessibilityState={{
                      disabled: o.disabled === true,
                      selected: o.selected === true,
                    }}
                    style={({ pressed }) => [
                      styles.tile,
                      o.selected && styles.on,
                      o.disabled && styles.off,
                      pressed && styles.down,
                    ]}
                  >
                    {o.glyph ? (
                      <Glyph
                        name={o.glyph}
                        color={
                          o.selected ? c.onPrimary : o.danger ? c.error : c.text
                        }
                      />
                    ) : null}
                    {o.mark ? (
                      <Text
                        style={[
                          styles.mark,
                          o.selected && styles.onText,
                          o.danger && styles.danger,
                        ]}
                      >
                        {o.mark}
                      </Text>
                    ) : null}
                    {o.label ? (
                      <Text
                        style={[
                          styles.label,
                          o.selected && styles.onText,
                          o.danger && styles.danger,
                        ]}
                        numberOfLines={1}
                      >
                        {o.label}
                      </Text>
                    ) : null}
                  </Pressable>
                ))}
              </View>
            ))}
            {children}
          </ScrollView>
        </Animated.View>
      </View>
    </Modal>
  );
}

const useStyles = themedStyles((c) => ({
  root: { flex: 1, justifyContent: "flex-end" },
  air: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: "rgba(10,20,26,0.55)",
  },
  sheet: {
    backgroundColor: c.background,
    padding: 16,
    paddingTop: 20,
    gap: 12,
    maxHeight: "82%",
  },
  title: { fontSize: 26, fontWeight: "800" },
  rows: { gap: 14 },
  row: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  tile: {
    flexGrow: 1,
    flexBasis: "21%",
    minHeight: 68,
    borderRadius: 7,
    paddingHorizontal: 6,
    alignItems: "center",
    justifyContent: "center",
    gap: 4,
    backgroundColor: c.surface,
    borderBottomWidth: 4,
    borderBottomColor: c.secondary,
  },
  on: { backgroundColor: c.primary, borderBottomColor: c.muted },
  off: { opacity: 0.35 },
  down: { borderBottomWidth: 0, marginTop: 4, minHeight: 64 },
  mark: { fontSize: 25, lineHeight: 28, fontWeight: "800" },
  label: { fontSize: 16, lineHeight: 19, fontWeight: "600" },
  onText: { color: c.onPrimary },
  danger: { color: c.error },
}));
