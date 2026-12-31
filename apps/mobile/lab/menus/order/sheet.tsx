// The exercises of a routine or a workout, to drag into order. It opens from an exercise's menu.
import type { Uuid } from "@lite/core";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useAppStore } from "@/data/app-store";
import { useAppearance } from "@/ui/appearance";
import { BottomSheet } from "@/ui/bottom-sheet";
import { Text, themedStyles, useColors } from "@/ui/theme";
import { BackTitle } from "../back-title";
import { unitsOf } from "./logic";
import { Grip, type Row, Sortable, SortableScroll, useShown } from "./sortable";

/** Around the exercises in a superset. */
const EDGE = 4;

export interface OrderItem {
  /** The entry's, so an exercise that's in there twice has two. */
  key: string;
  name: string;
  /** What tells it from the others, like "3 sets, Left". */
  about: string;
  superset: number | null;
}

export function OrderSheet({
  visible,
  items,
  marked,
  onOrder,
  onBack,
  onClose,
}: {
  visible: boolean;
  items: readonly OrderItem[];
  /** The one whose menu you came from. */
  marked: string | null;
  /** All the keys, each time you let go. */
  onOrder: (keys: string[]) => void;
  /** To the exercise's menu. */
  onBack: () => void;
  onClose: () => void;
}) {
  const styles = useStyles();
  const { bottom } = useSafeAreaInsets();
  const floats = useAppearance().nav === "one-ui";
  const units = unitsOf(items);
  const byKey = new Map(units.map((u) => [u[0]?.key ?? "", u]));
  // A superset goes by its first exercise's key, which changes when you reorder inside it.
  const names = useRef(new Map<string, string>());
  const nameOf = (unit: readonly OrderItem[]) => {
    const known = unit.map((i) => names.current.get(i.key)).find(Boolean);
    const name = known ?? unit[0]?.key ?? "";
    for (const i of unit) names.current.set(i.key, name);
    return name;
  };
  const named = new Map([...byKey.values()].map((u) => [nameOf(u), u]));
  /** How many exercises are above a unit while the units are in this order. */
  const order = [...named.keys()];
  const flat = (keys: readonly string[], inside?: [string, string[]]) =>
    keys.flatMap((k) =>
      inside?.[0] === k ? inside[1] : (named.get(k) ?? []).map((i) => i.key),
    );
  return (
    <BottomSheet
      visible={visible}
      onClose={onClose}
      onBack={onBack}
      style={{
        ...styles.sheet,
        ...(floats && { ...styles.floating, marginBottom: 8 + bottom }),
      }}
    >
      <View style={styles.title}>
        <BackTitle
          title="Exercise order"
          back="the exercise's menu"
          onBack={onBack}
        />
      </View>
      <SortableScroll>
        <Sortable
          keys={order}
          gap={8}
          corner={8}
          onOrder={(keys) => onOrder(flat(keys))}
        >
          {(key, row) => {
            const unit = named.get(key) ?? [];
            const [only] = unit;
            if (unit.length === 1 && only)
              return (
                <ItemRow item={only} row={row} marked={marked === only.key} />
              );
            return (
              <Superset unit={unit} row={row}>
                <Sortable
                  keys={unit.map((i) => i.key)}
                  gap={4}
                  corner={4}
                  onOrder={(keys) => onOrder(flat(order, [key, keys]))}
                >
                  {(k, inner) => {
                    const item = unit.find((i) => i.key === k);
                    return (
                      item && (
                        <ItemRow
                          item={item}
                          row={inner}
                          marked={marked === k}
                          inside
                        />
                      )
                    );
                  }}
                </Sortable>
              </Superset>
            );
          }}
        </Sortable>
      </SortableScroll>
    </BottomSheet>
  );
}

/** The workout's supersets by entry. The app's own page doesn't read them yet. */
export function useSupersets(workoutId: Uuid) {
  const app = useAppStore();
  const [groups, setGroups] = useState<ReadonlyMap<Uuid, number>>(new Map());
  useEffect(() => {
    void app.store
      .read((db) =>
        db.all<{ id: Uuid; g: number }>(
          "SELECT id, superset_group AS g FROM exercise_entries WHERE workout_id = ? AND superset_group IS NOT NULL",
          [workoutId],
        ),
      )
      .then((rows) => setGroups(new Map(rows.map((r) => [r.id, r.g]))));
  }, [app, workoutId]);
  return groups;
}

function ItemRow({
  item,
  row,
  marked,
  inside = false,
}: {
  item: OrderItem;
  row: Row;
  marked: boolean;
  inside?: boolean;
}) {
  const styles = useStyles();
  const c = useColors();
  const ref = useShown(marked);
  const ink = marked && styles.onMarked;
  return (
    <View
      ref={ref}
      collapsable={false}
      style={[
        styles.row,
        inside && styles.inside,
        marked && styles.marked,
        row.held && !marked && styles.held,
      ]}
    >
      <View
        style={styles.words}
        accessible
        accessibilityLabel={[item.name, item.about].filter(Boolean).join(", ")}
        accessibilityState={{ selected: marked }}
        {...row.actions}
      >
        <Text style={[styles.name, ink]} numberOfLines={2}>
          {item.name}
        </Text>
        {item.about ? (
          <Text role="small" style={ink} numberOfLines={1}>
            {item.about}
          </Text>
        ) : null}
      </View>
      {row.handle(
        <Grip
          color={marked ? c.onPrimary : c.muted}
          inset={inside ? EDGE : 0}
        />,
      )}
    </View>
  );
}

/** Its handle moves them all, and the ones inside change places among themselves. */
function Superset({
  unit,
  row,
  children,
}: {
  unit: readonly OrderItem[];
  row: Row;
  children: ReactNode;
}) {
  const styles = useStyles();
  const c = useColors();
  return (
    <View style={[styles.superset, row.held && styles.held]}>
      <View style={styles.head}>
        <View
          style={styles.words}
          accessible
          accessibilityLabel={`Superset, ${unit.map((i) => i.name).join(" and ")}`}
          {...row.actions}
        >
          <Text style={styles.name}>Superset</Text>
        </View>
        {row.handle(<Grip color={c.muted} inset={EDGE} />)}
      </View>
      {children}
    </View>
  );
}

const useStyles = themedStyles((c) => ({
  sheet: { maxHeight: "88%", paddingTop: 20 },
  floating: { marginHorizontal: 8, borderRadius: 16, paddingBottom: 16 },
  title: { paddingBottom: 16 },
  row: {
    minHeight: 64,
    borderRadius: 8,
    paddingLeft: 16,
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: c.background,
  },
  inside: {
    minHeight: 56,
    borderRadius: 4,
    paddingLeft: 12,
    backgroundColor: c.surface,
  },
  marked: { backgroundColor: c.primary },
  held: { backgroundColor: c.secondary },
  onMarked: { color: c.onPrimary },
  words: { flex: 1, minWidth: 0, gap: 2, paddingVertical: 8 },
  name: { fontWeight: "600" },
  superset: {
    borderRadius: 8,
    paddingHorizontal: EDGE,
    paddingBottom: EDGE,
    backgroundColor: c.background,
  },
  head: {
    minHeight: 48,
    paddingLeft: 12,
    flexDirection: "row",
    alignItems: "center",
  },
}));
