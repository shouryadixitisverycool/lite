import { Stack } from "expo-router";
import { ScrollView } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
  ModeSection,
  NavSection,
  ThemesSection,
} from "@/settings/appearance-sections";
import { themedStyles } from "@/ui/theme";

/** Light or dark, the theme of each, and the bottom bar. Saved on this phone only. */
export default function AppearanceScreen() {
  const styles = useStyles();
  const { bottom } = useSafeAreaInsets();
  return (
    <ScrollView
      style={styles.flex}
      contentContainerStyle={[styles.screen, { paddingBottom: 40 + bottom }]}
    >
      <Stack.Screen options={{ title: "Appearance" }} />
      <ModeSection />
      <ThemesSection />
      <NavSection />
    </ScrollView>
  );
}

const useStyles = themedStyles((c) => ({
  flex: { flex: 1, backgroundColor: c.background },
  screen: { padding: 16, gap: 24 },
}));
