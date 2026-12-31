import { useState } from "react";
import { ScrollView, View } from "react-native";
import { useAppStore } from "@/data/app-store";
import { isSize, MAX_SIZE, setSize, useKit } from "@/iron/gym";
import { type Kit, USUAL } from "@/iron/load";
import { Block, Section } from "@/settings/components";
import { Chip } from "@/ui/chip";
import { Haptic } from "@/ui/haptic";
import { PadSheet } from "@/ui/pad-sheet";
import { ScreenTitle } from "@/ui/screen-title";
import { type PadState, padPress } from "@/ui/stepper-logic";
import { useListEnd } from "@/ui/tab-room";
import { themedStyles } from "@/ui/theme";

const LISTS: { key: keyof Kit; title: string; one: string }[] = [
  { key: "barbell", title: "Barbells", one: "barbell" },
  { key: "ez", title: "EZ bars", one: "EZ bar" },
  { key: "plates", title: "Plates", one: "plate" },
];

/** The bars and plates your gym has, in your unit. Tap one to have it or not, or add a size. */
export default function GymScreen() {
  const styles = useStyles();
  const end = useListEnd(40);
  const unit = useAppStore().weightUnit;
  const [adding, setAdding] = useState<(typeof LISTS)[number] | null>(null);
  return (
    <ScrollView
      style={styles.flex}
      contentContainerStyle={[styles.screen, end]}
    >
      <ScreenTitle title="Bars and plates" />
      {LISTS.map((list) => (
        <Section
          key={list.key}
          title={`${list.title}, ${unit}`}
          footer={list.key === "plates" ? "Kept on this phone only." : null}
        >
          <Sizes
            // Each unit has its own.
            key={unit}
            list={list.key}
            one={list.one}
            onAdd={() => setAdding(list)}
          />
        </Section>
      ))}
      {adding && (
        <AddSheet
          title={`Add ${adding.one === "EZ bar" ? "an" : "a"} ${adding.one}`}
          onDone={(size) => {
            setAdding(null);
            setSize(unit, adding.key, size, true);
          }}
          onClose={() => setAdding(null)}
        />
      )}
    </ScrollView>
  );
}

function Sizes(props: { list: keyof Kit; one: string; onAdd(): void }) {
  const styles = useStyles();
  const { list } = props;
  const unit = useAppStore().weightUnit;
  const yours = useKit(unit)[list];
  // A size you added and turned off stays until you leave, in case it was a slip.
  const [seen, setSeen] = useState(yours);
  if (yours.some((s) => !seen.includes(s)))
    setSeen([...new Set([...seen, ...yours])]);
  const sizes = [...new Set([...USUAL[unit][list], ...seen, ...yours])].sort(
    (a, b) => b - a,
  );
  return (
    <Block>
      <View style={styles.sizes}>
        {sizes.map((size) => {
          const on = yours.includes(size);
          const last = on && yours.length === 1;
          return (
            <Chip
              key={size}
              label={String(size)}
              selected={on}
              haptic="none"
              onPress={() => {
                if (setSize(unit, list, size, !on)) Haptic.tick();
                else Haptic.reject();
              }}
              accessibilityLabel={`${size} ${unit} ${props.one}`}
              {...(last && { accessibilityHint: "You need at least one" })}
            />
          );
        })}
        <Chip
          icon="add"
          label="Add"
          haptic="tap"
          onPress={props.onAdd}
          accessibilityLabel={`Add ${props.one}`}
        />
      </View>
    </Block>
  );
}

function AddSheet(props: {
  title: string;
  onDone(size: number): void;
  onClose(): void;
}) {
  const unit = useAppStore().weightUnit;
  const [pad, setPad] = useState<PadState>({ draft: "", fresh: true });
  const size = Number(pad.draft);
  return (
    <PadSheet
      title={props.title}
      readout={`${pad.draft || "0"} ${unit}`}
      typed={pad.draft !== ""}
      decimals
      doneDisabled={!isSize(size)}
      // Hundredths are as fine as a stored pound gets.
      onKey={(key) =>
        setPad((p) => {
          const next = padPress(p, key);
          return /^\d*\.\d{3}/.test(next.draft) || Number(next.draft) > MAX_SIZE
            ? p
            : next;
        })
      }
      onDone={() => {
        Haptic.confirm();
        props.onDone(size);
      }}
      onClose={props.onClose}
    />
  );
}

const useStyles = themedStyles((c) => ({
  flex: { flex: 1, backgroundColor: c.background },
  screen: { padding: 16, gap: 24 },
  // Chips are 36 tall in a 48 touch area.
  sizes: { flexDirection: "row", flexWrap: "wrap", gap: 12 },
}));
