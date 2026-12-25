import { usePathname } from "expo-router";
import { type ReactNode, useState } from "react";
import { Linking, useWindowDimensions, View } from "react-native";
import { Pressable } from "@/ui/pressable";
import { Text, themedStyles, useColors } from "@/ui/theme";
import { DEMO } from ".";

// It says which file to download and what else you need. GitHub's "latest
// release" is often the server, and its release search can miss an app release.
const GET_APP =
  "https://github.com/shouryadixitisverycool/lite#installing-the-app";

/** A tablet or a computer. A phone on its side is too short to count. */
const isWide = () =>
  window.self === window.top &&
  window.innerWidth >= 700 &&
  window.innerHeight >= 500;

/** Below this, the workout's rest buttons need the bar's room. */
const SHORT = 640;

/** The demo's bar above the app. On a wide window, the app sits in a phone-sized frame. */
export function DemoShell({ children }: { children: ReactNode }) {
  return DEMO ? <Shell>{children}</Shell> : children;
}

function Shell({ children }: { children: ReactNode }) {
  const styles = useStyles();
  const c = useColors();
  const path = usePathname();
  const short = useWindowDimensions().height < SHORT;
  const lifting = path === "/" || path === "/workout";
  // Decided once, since changing it would start the demo over.
  const [wide] = useState(isWide);
  // The app sizes itself by the window, so on a wide one it needs a window of its own.
  if (wide)
    return (
      <View style={styles.desk}>
        <iframe
          title="lite demo"
          src={window.location.href}
          style={{
            boxSizing: "border-box",
            width: 412,
            maxWidth: "100%",
            height: "100%",
            maxHeight: 892,
            border: `1px solid ${c.line}`,
            borderRadius: 28,
          }}
        />
      </View>
    );
  return (
    <>
      {!(short && lifting) && (
        <View style={styles.bar}>
          <Text style={styles.label}>Demo</Text>
          <Pressable
            haptic="none"
            accessibilityRole="link"
            onPress={() => void Linking.openURL(GET_APP)}
            hitSlop={4}
            style={styles.link}
          >
            <Text style={styles.linkText}>Get the app</Text>
          </Pressable>
        </View>
      )}
      <View style={styles.app}>{children}</View>
    </>
  );
}

const useStyles = themedStyles((c) => ({
  desk: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    padding: 24,
    backgroundColor: c.background,
  },
  bar: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    height: 40,
    paddingLeft: 16,
    backgroundColor: c.secondary,
  },
  label: { fontSize: 14, fontWeight: "600" },
  link: { height: 40, justifyContent: "center", paddingHorizontal: 16 },
  linkText: { fontSize: 14, fontWeight: "600", color: c.primary },
  app: { flex: 1, minHeight: 0 },
}));
