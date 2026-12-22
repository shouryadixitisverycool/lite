import { Stack, useRouter } from "expo-router";
import { View } from "react-native";
import { Button } from "@/ui/button";
import { Text, themedStyles } from "@/ui/theme";

/** A link to a screen that doesn't exist, like a mistyped lite:// link. */
export default function NotFoundScreen() {
  const styles = useStyles();
  const router = useRouter();
  return (
    <View style={styles.screen}>
      <Stack.Screen options={{ title: "" }} />
      <Text role="heading">This link doesn't work</Text>
      <Text role="small">It may be incomplete or mistyped.</Text>
      <View style={styles.action}>
        <Button
          haptic="none"
          label="Go to Home"
          kind="primary"
          onPress={() => router.dismissTo("/")}
        />
      </View>
    </View>
  );
}

const useStyles = themedStyles((c) => ({
  screen: { flex: 1, padding: 16, gap: 6, backgroundColor: c.background },
  action: { marginTop: 12, alignItems: "flex-start" },
}));
