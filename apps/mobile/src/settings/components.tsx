import type { ReactNode } from "react";
import { ActivityIndicator, StyleSheet, View } from "react-native";
import { Icon, type IconName } from "@/ui/icon";
import { Press, T, useRoom } from "@/ui/kit";

/** One fact, a line under it when it needs one, and what you can do about it. */
export function Fact({
  icon,
  title,
  sub,
  right,
  onPress,
  spoken,
  hint,
  busy = false,
  alarm = false,
}: {
  icon: IconName;
  title: string;
  sub?: string | null | undefined;
  right?: ReactNode;
  onPress?: (() => void) | undefined;
  spoken?: string | undefined;
  hint?: string | undefined;
  busy?: boolean | undefined;
  /** Something is wrong here. Pair it with the alarm in words. */
  alarm?: boolean | undefined;
}) {
  const room = useRoom();
  const ink = alarm ? room.heatInk : room.ink;
  const body = (
    <>
      <View style={styles.icon}>
        {busy ? (
          <ActivityIndicator color={ink} />
        ) : (
          <Icon name={icon} size={24} color={ink} />
        )}
      </View>
      <View style={styles.words}>
        <T as="num" style={{ color: ink }} numberOfLines={2}>
          {title}
        </T>
        {sub ? (
          <T as="small" tone="soft">
            {sub}
          </T>
        ) : null}
      </View>
      {right}
    </>
  );
  const look = [styles.fact, { backgroundColor: room.pad }];
  if (!onPress)
    return (
      <View
        style={look}
        accessible={!right}
        {...(spoken && !right ? { accessibilityLabel: spoken } : {})}
      >
        {body}
      </View>
    );
  return (
    <Press
      label={spoken ?? [title, sub].filter(Boolean).join(". ")}
      hint={hint}
      busy={busy}
      give={0.97}
      onPress={onPress}
      style={look}
    >
      {body}
    </Press>
  );
}

/** A count that's worth its own line only when it isn't zero. */
export function Count({
  n,
  label,
  hint,
  loud = false,
}: {
  n: number;
  label: string;
  hint?: string | null | undefined;
  loud?: boolean;
}) {
  return (
    <View
      style={styles.count}
      accessible
      accessibilityLabel={`${label}, ${n.toLocaleString("en-US")}${hint ? `. ${hint}` : ""}`}
    >
      <T
        as={loud ? "big" : "num"}
        tone={loud ? "ink" : "soft"}
        style={styles.n}
      >
        {n.toLocaleString("en-US")}
      </T>
      <View style={styles.words}>
        <T {...(loud && { as: "title" })} tone={loud ? "ink" : "soft"}>
          {label}
        </T>
        {hint ? (
          <T as="small" tone="soft">
            {hint}
          </T>
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  fact: {
    flexDirection: "row",
    alignItems: "center",
    gap: 14,
    minHeight: 66,
    borderRadius: 24,
    paddingLeft: 18,
    paddingRight: 12,
    paddingVertical: 11,
  },
  icon: { width: 26, alignItems: "center" },
  words: { flex: 1, gap: 1 },
  count: { flexDirection: "row", alignItems: "center", gap: 14 },
  n: { minWidth: 74, textAlign: "right" },
});
