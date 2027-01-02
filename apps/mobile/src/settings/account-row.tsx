import type { SyncDiagnostics } from "@lite/core";
import { useRouter } from "expo-router";
import { StyleSheet, View } from "react-native";
import { useAppStore } from "@/data/app-store";
import { DEMO } from "@/demo";
import {
  useConnectionStatus,
  useLogSafe,
  useSyncedAt,
} from "@/sync/connection-sheet";
import { FitStatus } from "@/sync/connection-status";
import { Icon } from "@/ui/icon";
import { useLargeText } from "@/ui/large-text";
import { Pressable } from "@/ui/pressable";
import { Text, themedStyles, useColors } from "@/ui/theme";
import { useEngineState } from "./hooks";
import { accountStatus, syncSummary } from "./logic";

/**
 * Your picture and name, and how sync is going. The connection's words take the line under the
 * name for a few seconds, and as long as it lasts when it needs someone. Its icon stays on the picture.
 */
export function AccountRow({
  name,
  diag,
}: {
  name: string;
  /** Undefined until it's read. */
  diag: SyncDiagnostics | undefined;
}) {
  const styles = useStyles();
  const c = useColors();
  const router = useRouter();
  const app = useAppStore();
  const { state, nowMs } = useEngineState();
  const syncedAt = useSyncedAt();
  const { said, open, sheet } = useConnectionStatus(useLogSafe());
  // A retry that hasn't lasted long enough to say why isn't news yet.
  const engine =
    state.status === "backoff" ? { ...state, status: "idle" as const } : state;
  const healthy = !diag
    ? null
    : // The demo has no server to sync with.
      DEMO
      ? `@${app.session.user.username}`
      : accountStatus(diag, syncSummary(diag, engine, nowMs)).text;
  const text = said?.text;
  const large = useLargeText();
  const quiet =
    !text || text.kind === "good"
      ? healthy
      : syncedAt
        ? `Last synced ${syncedAt}`
        : text.title;
  return (
    <View style={styles.me}>
      {/* Behind the rest, so the connection is a button of its own and not one inside another. */}
      <Pressable
        feedback="dim"
        onPress={() => router.push("/settings/account")}
        accessibilityRole="button"
        accessibilityLabel={`Account, ${name}${!text && healthy ? `. ${healthy}` : ""}`}
        style={StyleSheet.absoluteFill}
      />
      <View style={styles.avatar} pointerEvents="none">
        <Text role="value" allowFontScaling={false} style={styles.letter}>
          {[...name.trim()][0]?.toUpperCase() ?? "?"}
        </Text>
        {text && (
          <View style={styles.mark}>
            <Icon
              name={text.icon}
              size="caret"
              color={text.kind === "act" ? "error" : "text"}
            />
          </View>
        )}
      </View>
      <View style={styles.grow} pointerEvents="box-none">
        <View pointerEvents="none">
          <Text role="title">{name}</Text>
        </View>
        {text && said?.words && !large ? (
          <FitStatus
            text={text}
            tries={[
              { words: text.title, role: "small" },
              { words: text.short, role: "small" },
            ]}
            onPress={open}
          />
        ) : text ? (
          <Pressable
            feedback="dim"
            onPress={open}
            hitSlop={SLOP}
            accessibilityRole="button"
            accessibilityLabel={
              said?.words || quiet === text.title
                ? text.title
                : `${text.title}. ${quiet}`
            }
            accessibilityHint="Says more"
          >
            {/* Large text wraps. The icon is on the picture. */}
            <Text
              role="small"
              style={said?.words && text.kind === "act" && { color: c.error }}
            >
              {said?.words ? text.title : quiet}
            </Text>
          </Pressable>
        ) : (
          healthy && (
            <View pointerEvents="none">
              <Text role="small">{healthy}</Text>
            </View>
          )
        )}
      </View>
      <View pointerEvents="none">
        <Icon name="chevron_right" color="muted" />
      </View>
      {sheet}
    </View>
  );
}

/** Up it's less, so the name still opens the account. */
const SLOP = { top: 6, bottom: 15 };

const useStyles = themedStyles((c) => ({
  me: {
    flexDirection: "row",
    alignItems: "center",
    gap: 14,
    minHeight: 64,
    paddingRight: 16,
  },
  grow: { flex: 1, minWidth: 0 },
  avatar: {
    width: 52,
    height: 52,
    borderRadius: 26,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: c.accent,
  },
  letter: { color: c.onAccent },
  mark: {
    position: "absolute",
    right: -6,
    bottom: -4,
    width: 24,
    height: 24,
    borderRadius: 12,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: c.surface,
    borderWidth: 2,
    borderColor: c.background,
  },
}));
