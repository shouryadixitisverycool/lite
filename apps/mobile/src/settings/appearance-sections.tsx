import { useRouter } from "expo-router";
import type { ReactNode } from "react";
import { View } from "react-native";
import { changeAppearance, useAppearance } from "@/ui/appearance";
import { Icon } from "@/ui/icon";
import { useLargeText } from "@/ui/large-text";
import type { Palette, Scheme } from "@/ui/palettes";
import { Pressable } from "@/ui/pressable";
import { Segmented } from "@/ui/segmented";
import { Text, themedStyles } from "@/ui/theme";
import { ThemeOrb } from "@/ui/theme-orb";
import {
  type AppearanceChoice,
  type NavStyle,
  paletteOf,
  shownTheme,
  type Theme,
  type ThemeMode,
  themesFor,
} from "@/ui/themes";
import { Divider, Section } from "./components";
import { notifyFailure, UNSAVED_SETTING } from "./failure";
import { Card } from "./page";

function choose(change: Partial<AppearanceChoice>) {
  try {
    changeAppearance(change);
  } catch (e) {
    notifyFailure("Couldn't save the appearance", e, UNSAVED_SETTING);
  }
}

/** Light or dark right in Settings, with the themes you have now on the way to the rest. */
export function LookSection() {
  const styles = useStyles();
  const router = useRouter();
  const { mode, light, dark, system } = useAppearance();
  return (
    <Card>
      <Pressable
        feedback="dim"
        onPress={() => router.push("/settings/appearance")}
        accessibilityRole="button"
        accessibilityLabel="Look. Themes and bottom bar"
        style={styles.look}
      >
        <View style={styles.lookWords}>
          <Text role="title">Look</Text>
          <Text role="small">Themes and bottom bar</Text>
        </View>
        {mode !== "dark" && (
          <ThemeOrb
            palette={paletteOf(light, "light", system)}
            scheme="light"
            size={40}
          />
        )}
        {mode !== "light" && (
          <ThemeOrb
            palette={paletteOf(dark, "dark", system)}
            scheme="dark"
            size={40}
          />
        )}
        <Icon name="chevron_right" color="muted" />
      </Pressable>
      <Segmented
        label="Light or dark"
        value={mode}
        onChange={(next) => choose({ mode: next })}
        options={MODES.map((m) => ({ value: m.mode, label: m.label }))}
      />
    </Card>
  );
}

/** A title over cards that stand on the page, where `Section` puts its rows on one card. */
function Group({
  title,
  footer,
  children,
}: {
  title: string;
  footer?: string;
  children: ReactNode;
}) {
  const styles = useStyles();
  return (
    <View style={styles.group}>
      <Text style={styles.groupTitle} accessibilityRole="header">
        {title}
      </Text>
      {children}
      {footer && <Text role="small">{footer}</Text>}
    </View>
  );
}

const MODES: readonly { mode: ThemeMode; label: string }[] = [
  { mode: "system", label: "System" },
  { mode: "light", label: "Light" },
  { mode: "dark", label: "Dark" },
];

/** System, light or dark, each drawn in the themes chosen for it. */
export function ModeSection() {
  const styles = useStyles();
  const large = useLargeText();
  const { mode, light, dark, system } = useAppearance();
  const palettes = {
    light: paletteOf(light, "light", system),
    dark: paletteOf(dark, "dark", system),
  };
  return (
    <Group title="Light or dark">
      <View
        style={[styles.modes, large && styles.modesLarge]}
        accessibilityRole="radiogroup"
      >
        {MODES.map((m) => {
          const selected = m.mode === mode;
          return (
            <Pressable
              key={m.mode}
              haptic={selected ? "none" : "tick"}
              onPress={() => choose({ mode: m.mode })}
              accessibilityRole="radio"
              accessibilityLabel={m.label}
              accessibilityState={{ checked: selected }}
              style={[
                styles.card,
                styles.mode,
                large ? styles.modeLarge : styles.modeEven,
                selected && styles.cardOn,
              ]}
            >
              <View style={styles.screens}>
                {m.mode !== "dark" && <MiniScreen palette={palettes.light} />}
                {m.mode !== "light" && <MiniScreen palette={palettes.dark} />}
              </View>
              <Text style={styles.label}>{m.label}</Text>
            </Pressable>
          );
        })}
      </View>
    </Group>
  );
}

/** A page with a card, two lines and a main button, in a theme's own colours. */
function MiniScreen({ palette: p }: { palette: Palette }) {
  const styles = useStyles();
  return (
    <View style={[styles.mini, { backgroundColor: p.background }]}>
      <View style={[styles.miniCard, { backgroundColor: p.surface }]}>
        <View style={[styles.miniLine, { backgroundColor: p.text }]} />
        <View
          style={[
            styles.miniLine,
            styles.miniShort,
            { backgroundColor: p.muted },
          ]}
        />
      </View>
      <View style={[styles.miniButton, { backgroundColor: p.accent }]} />
    </View>
  );
}

/** Two themes to a row. One left over at the end fills its row. */
export function ThemesSection() {
  const styles = useStyles();
  const { system } = useAppearance();
  return (
    <Group
      title="Themes"
      footer="Tap a name to use the theme for light and dark, or one of its circles for that mode only."
    >
      <View style={styles.grid}>
        {themesFor(system).map((theme) => (
          <ThemeCard key={theme.id} theme={theme} />
        ))}
      </View>
    </Group>
  );
}

function ThemeCard({ theme }: { theme: Theme }) {
  const styles = useStyles();
  const choice = useAppearance();
  const light = shownTheme(choice.light, choice.system);
  const dark = shownTheme(choice.dark, choice.system);
  const { id, name } = theme;
  const both = light === id && dark === id;
  return (
    <View style={[styles.card, styles.theme]}>
      {/* Under the circles and apart from them, so a screen reader finds all three. */}
      <Pressable
        haptic={both ? "none" : "tick"}
        feedback="dim"
        onPress={() => choose({ light: id, dark: id })}
        accessibilityRole="button"
        accessibilityLabel={`${name}, light and dark`}
        accessibilityState={{ selected: both }}
        style={styles.whole}
      >
        <Text style={styles.label} numberOfLines={2}>
          {name}
        </Text>
      </Pressable>
      <View style={styles.orbs} pointerEvents="box-none">
        <OrbButton theme={theme} scheme="light" selected={light === id} />
        <OrbButton theme={theme} scheme="dark" selected={dark === id} />
      </View>
    </View>
  );
}

function OrbButton({
  theme: { id, name, palettes },
  scheme,
  selected,
}: {
  theme: Theme;
  scheme: Scheme;
  selected: boolean;
}) {
  const styles = useStyles();
  return (
    <Pressable
      haptic={selected ? "none" : "tick"}
      onPress={() => choose({ [scheme]: id })}
      hitSlop={4}
      accessibilityRole="radio"
      accessibilityLabel={`${name}, ${scheme} theme`}
      accessibilityHint={`Changes ${scheme} mode only`}
      accessibilityState={{ checked: selected }}
      style={[styles.ring, selected && styles.ringOn]}
    >
      <ThemeOrb palette={palettes[scheme]} scheme={scheme} size={ORB} />
      {selected && (
        <View style={styles.badge}>
          <Icon
            name={scheme === "light" ? "light_mode" : "dark_mode"}
            size="caret"
            color="onPrimary"
          />
        </View>
      )}
    </Pressable>
  );
}

const NAVS: readonly {
  nav: NavStyle;
  label: string;
  about: string;
  /** What a screen reader says in place of `about`, for someone who can't see the bar. */
  spoken: string;
}[] = [
  {
    nav: "one-ui",
    label: "One UI",
    about: "Floating icons and a start button",
    spoken:
      "A floating bar of icons, with a separate button that starts or resumes a workout.",
  },
  {
    nav: "material",
    label: "Material",
    about: "Names under the icons",
    spoken: "A bar along the bottom, with a name under each icon.",
  },
];

/** Which bottom bar the four main screens have. */
export function NavSection() {
  const styles = useStyles();
  const { nav } = useAppearance();
  return (
    <Section title="Navigation">
      <View accessibilityRole="radiogroup">
        {NAVS.map((n, i) => {
          const selected = n.nav === nav;
          return (
            <View key={n.nav}>
              {i > 0 && <Divider />}
              <Pressable
                haptic={selected ? "none" : "tick"}
                feedback="dim"
                onPress={() => choose({ nav: n.nav })}
                accessibilityRole="radio"
                accessibilityLabel={`${n.label}. ${n.spoken}`}
                accessibilityState={{ checked: selected }}
                style={styles.nav}
              >
                <View style={styles.navText}>
                  <Text style={styles.label}>{n.label}</Text>
                  <Text role="small">{n.about}</Text>
                </View>
                <View style={[styles.radio, selected && styles.radioOn]}>
                  {selected && <View style={styles.radioDot} />}
                </View>
              </Pressable>
            </View>
          );
        })}
      </View>
    </Section>
  );
}

const ORB = 52;

const useStyles = themedStyles((c) => ({
  look: {
    minHeight: 48,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  lookWords: { flex: 1, minWidth: 0 },
  group: { gap: 8 },
  groupTitle: { fontSize: 18, fontWeight: "600" },
  card: {
    borderRadius: 8,
    borderWidth: 2,
    borderColor: c.surface,
    backgroundColor: c.surface,
  },
  cardOn: { borderColor: c.primary },
  label: { fontSize: 16, fontWeight: "500" },
  modes: { flexDirection: "row", gap: 8 },
  mode: { alignItems: "center", gap: 8, padding: 8 },
  // Large text splits "System" on a third of a narrow phone.
  modesLarge: { flexWrap: "wrap" },
  modeLarge: { flexGrow: 1, minWidth: "30%" },
  modeEven: { flex: 1 },
  screens: {
    alignSelf: "stretch",
    height: 84,
    flexDirection: "row",
    borderRadius: 6,
    borderWidth: 1,
    borderColor: c.line,
    overflow: "hidden",
  },
  mini: { flex: 1, padding: 6, justifyContent: "space-between" },
  miniCard: { borderRadius: 4, padding: 6, gap: 4 },
  miniLine: { height: 4, borderRadius: 2 },
  miniShort: { width: "60%" },
  miniButton: { height: 14, borderRadius: 4 },
  grid: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  theme: { flexGrow: 1, flexBasis: "45%" },
  // In the layout, so the card grows with large text. The circles lie over its top.
  whole: {
    flexGrow: 1,
    alignItems: "center",
    paddingHorizontal: 8,
    paddingTop: 14 + ORB + 10 + 10,
    paddingBottom: 12,
  },
  orbs: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    flexDirection: "row",
    justifyContent: "center",
    gap: 10,
    paddingTop: 14,
  },
  ring: {
    padding: 3,
    borderRadius: 100,
    borderWidth: 2,
    borderColor: c.surface,
  },
  ringOn: { borderColor: c.primary },
  badge: {
    position: "absolute",
    right: -4,
    bottom: -4,
    width: 24,
    height: 24,
    borderRadius: 12,
    borderWidth: 2,
    borderColor: c.surface,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: c.primary,
  },
  nav: {
    minHeight: 64,
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingHorizontal: 16,
    paddingVertical: 12,
  },
  navText: { flex: 1, gap: 2 },
  radio: {
    width: 24,
    height: 24,
    borderRadius: 12,
    borderWidth: 2,
    borderColor: c.muted,
    alignItems: "center",
    justifyContent: "center",
  },
  radioOn: { borderColor: c.primary },
  radioDot: {
    width: 12,
    height: 12,
    borderRadius: 6,
    backgroundColor: c.primary,
  },
}));
