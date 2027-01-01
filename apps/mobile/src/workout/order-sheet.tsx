// The exercises of a routine or a workout, to drag into order. It opens from an exercise's menu.
import { type ReactNode, useRef } from "react";
import { View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useAppearance } from "@/ui/appearance";
import { BackTitle } from "@/ui/back-title";
import { BottomSheet } from "@/ui/bottom-sheet";
import { useLargeText } from "@/ui/large-text";
import { Text, themedStyles, useColors } from "@/ui/theme";
import { keepOrder, unitsOf } from "./order-logic";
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
  // A superset keeps its name in the list when you reorder inside it.
  const names = useRef(new Map<string, string>());
  const named = new Map<string, OrderItem[]>();
  for (const unit of unitsOf(items)) {
    const [first] = unit;
    if (!first) continue;
    const known = unit
      .map((i) => names.current.get(i.key))
      // Another phone can have pulled a superset apart, and then only one part keeps it.
      .find((n) => n !== undefined && !named.has(n));
    let name =
      unit.length === 1 ? first.key : (known ?? `superset-${first.key}`);
    while (named.has(name)) name += "+";
    if (unit.length > 1) for (const i of unit) names.current.set(i.key, name);
    named.set(name, unit);
  }
  const order = [...named.keys()];
  /** Every exercise, also when another phone changed some while you held one. */
  const flat = (keys: readonly string[], inside?: [string, string[]]) => {
    const all = keys.flatMap((k) =>
      inside?.[0] === k
        ? inside[1]
        : (named.get(k)?.map((i) => i.key) ??
          // It was a superset, and it's in parts now.
          items
            .filter((i) => names.current.get(i.key) === k)
            .map((i) => i.key)),
    );
    return keepOrder(
      [...new Set(all)],
      items.map((i) => i.key),
    );
  };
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
            // Another phone took it out while you held one.
            if (!only) return null;
            if (unit.length === 1)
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

const placeOf = ({ index, count }: Row) => `${index + 1} of ${count}`;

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
  const large = useLargeText();
  const ref = useShown(marked);
  const ink = marked && styles.onMarked;
  return row.hold(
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
        accessibilityLabel={[item.name, item.about, placeOf(row)]
          .filter(Boolean)
          .join(", ")}
        accessibilityState={{ selected: marked }}
        {...row.actions}
      >
        <Text style={[styles.name, ink]} numberOfLines={large ? undefined : 2}>
          {item.name}
        </Text>
        {item.about ? (
          <Text role="small" style={ink} numberOfLines={large ? undefined : 1}>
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
    </View>,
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
      {row.hold(
        <View style={styles.head}>
          <View
            style={styles.words}
            accessible
            accessibilityLabel={`Superset, ${unit.map((i) => i.name).join(" and ")}, ${placeOf(row)}`}
            {...row.actions}
          >
            <Text style={styles.name}>Superset</Text>
          </View>
          {row.handle(<Grip color={c.muted} inset={EDGE} />)}
        </View>,
      )}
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
