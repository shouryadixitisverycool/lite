import { type ReactNode, useCallback, useRef, useState } from "react";
import { View } from "react-native";
import { useAppStore } from "@/data/app-store";
import { clockTime, dayMonthLabel } from "@/history/logic";
import { BottomSheet, SheetScroll } from "@/ui/bottom-sheet";
import { Button } from "@/ui/button";
import { Icon } from "@/ui/icon";
import { Text, themedStyles } from "@/ui/theme";
import type { ConnectionId, ConnectionState } from "./connection";
import { connectionText } from "./connection-text";
import { type Said, type Shows, useConnection } from "./use-connection";
import { useConnectionAction } from "./use-connection-action";

/** For these, "it's safe on this phone" would be wrong, or is in the words already. */
const NO_SAFE: ReadonlySet<ConnectionId> = new Set([
  "back",
  "full",
  "rejected",
  "unsaved",
  "waiting",
]);

/** When sync last worked, like "at 17:32" or "on 2 Jan", or null if it hasn't since lite opened. */
export function useSyncedAt(): string | null {
  const ms = useAppStore().sync.connection.syncedAt();
  if (ms === null) return null;
  const now = Date.now();
  return new Date(ms).toDateString() === new Date(now).toDateString()
    ? `at ${clockTime(ms)}`
    : `on ${dayMonthLabel(ms, now)}`;
}

/** What's kept on the phone. `at` is when sync last worked, if it has. */
export type Safe = (at: string | null, state: ConnectionState) => string;

/** What's safe on a page about friends. */
export const friendsSafe: Safe = (at) =>
  `You see what arrived last${at ? `, ${at}` : ""}. Reactions you send now go out later.`;

/** What's safe on any other page. */
export const logSafe: Safe = (at) =>
  `Everything you log stays on this phone until it syncs.${at ? ` Last synced ${at}.` : ""}`;

/**
 * What a tap on the connection opens: what's happening, what's safe, and the one thing to do.
 * It follows the connection while it's open. `safe` says what's kept on the phone.
 */
export function ConnectionSheet({
  said,
  safe,
  onClose,
}: {
  /** Null while it's closed. */
  said: Said | null;
  safe: Safe;
  onClose: () => void;
}) {
  const styles = useStyles();
  const act = useConnectionAction();
  const syncedAt = useSyncedAt();
  // The sheet slides away with its words on.
  const last = useRef(said);
  if (said) last.current = said;
  const shown = last.current;
  if (!shown) return null;
  const { state } = shown;
  const { kind, icon, title, detail, button } = connectionText(state);
  return (
    <BottomSheet visible={said !== null} onClose={onClose} style={styles.sheet}>
      <SheetScroll>
        <View style={styles.content}>
          <Icon
            name={icon}
            size="large"
            color={kind === "act" ? "error" : "text"}
          />
          <View style={styles.words}>
            <Text role="title" accessibilityRole="header">
              {title}
            </Text>
            <Text>{detail}</Text>
          </View>
          {!NO_SAFE.has(state.id) && (
            <View style={styles.safe}>
              <Icon name="smartphone" size="small" color="muted" />
              <Text role="small" style={styles.grow}>
                {safe(syncedAt, state)}
              </Text>
            </View>
          )}
          {button && (
            <Button
              label={button.label}
              kind={kind === "act" ? "primary" : "secondary"}
              onPress={() => {
                onClose();
                act(button.action);
              }}
            />
          )}
        </View>
      </SheetScroll>
    </BottomSheet>
  );
}

/** The connection on this screen, with the sheet a tap on it opens. */
export function useConnectionStatus(
  safe: Safe,
  shows?: Shows,
): {
  said: Said | null;
  open: () => void;
  /** Goes anywhere on the screen. */
  sheet: ReactNode;
} {
  const said = useConnection(shows);
  const [opened, setOpened] = useState(false);
  const open = useCallback(() => setOpened(true), []);
  // It's over while the sheet is open.
  if (opened && !said) setOpened(false);
  return {
    said,
    open,
    sheet: (
      <ConnectionSheet
        said={opened ? said : null}
        safe={safe}
        onClose={() => setOpened(false)}
      />
    ),
  };
}

const useStyles = themedStyles(() => ({
  sheet: { maxHeight: "85%" },
  content: { padding: 16, paddingTop: 24, gap: 16 },
  words: { gap: 6 },
  safe: { flexDirection: "row", gap: 8 },
  grow: { flex: 1 },
}));
