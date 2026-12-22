// Lines of a list: a body wearing the work, then only names and numbers.
import type { ReactNode } from "react";
import { StyleSheet, View } from "react-native";
import type { Person } from "@/stage/people";
import { Icon } from "@/ui/icon";
import { Press, T, useRoom } from "@/ui/kit";
import type { Heat } from "./heat";
import { MiniBody } from "./mini";

export function BodyRow({
  person,
  heat,
  crop,
  title,
  sub,
  right,
  records = 0,
  onPress,
  onLongPress,
  label,
  hint,
  children,
  size = 64,
  side,
}: {
  person: Person;
  heat: Heat;
  crop?: boolean | undefined;
  title: string;
  sub?: string | null | undefined;
  right?: ReactNode | undefined;
  /** Records set in it. */
  records?: number | undefined;
  onPress?: (() => void) | undefined;
  onLongPress?: (() => void) | undefined;
  label: string;
  hint?: string | undefined;
  children?: ReactNode | undefined;
  size?: number | undefined;
  side?: "front" | "back" | undefined;
}) {
  const room = useRoom();
  const inner = (
    <>
      <View style={[styles.body, { width: crop ? size : size * 0.62 }]}>
        <MiniBody
          person={person}
          heat={heat}
          size={size}
          crop={crop}
          {...(side && { side })}
        />
      </View>
      <View style={styles.words}>
        <T
          as="title"
          numberOfLines={2}
          style={right ? styles.beside : styles.alone}
        >
          {title}
        </T>
        {sub ? (
          <T as="small" tone="soft" numberOfLines={1}>
            {sub}
          </T>
        ) : null}
        {children}
      </View>
      {records > 0 && (
        <View style={styles.records}>
          <Icon name="peak" size={20} color={room.heatInk} />
          {records > 1 && (
            <T as="small" tone="heat">
              {records}
            </T>
          )}
        </View>
      )}
      {right}
    </>
  );
  if (!onPress)
    return (
      <View style={styles.row} accessible accessibilityLabel={label}>
        {inner}
      </View>
    );
  return (
    <Press
      label={label}
      hint={hint}
      onPress={onPress}
      onLongPress={onLongPress}
      give={0.97}
      style={styles.row}
    >
      {inner}
    </Press>
  );
}

/** A number with its unit, spoken whole. */
export function Num({
  value,
  unit,
  label,
  as = "big",
  tone = "ink",
}: {
  value: string;
  unit?: string | undefined;
  label: string;
  as?: "huge" | "big" | "title" | undefined;
  tone?: "ink" | "heat" | undefined;
}) {
  return (
    <View style={styles.num} accessible accessibilityLabel={label}>
      <T
        as={as}
        tone={tone}
        numberOfLines={1}
        style={
          as === "big" && value.length > 4
            ? { fontSize: value.length > 5 ? 19 : 23 }
            : undefined
        }
      >
        {value}
      </T>
      {unit ? (
        <T as="small" tone="soft" numberOfLines={1}>
          {unit}
        </T>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  alone: { fontSize: 17, lineHeight: 21 },
  /** A size down next to a number, so a lift's name still fits. */
  beside: { fontSize: 15, lineHeight: 19 },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 14,
    minHeight: 72,
    paddingVertical: 4,
  },
  body: { alignItems: "center" },
  words: { flex: 1, gap: 2 },
  records: { flexDirection: "row", alignItems: "center", gap: 3 },
  num: { flex: 1, gap: 0 },
});
