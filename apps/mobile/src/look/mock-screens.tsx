// Mock only, for the design review: every screen the picker touches, with made-up people.
import { useLocalSearchParams } from "expo-router";
import { useMemo, useState } from "react";
import { ScrollView, View } from "react-native";
import type { FigureSpec, Scene } from "@/stage/engine";
import { LookCanvas } from "@/stage/look-canvas";
import { castCrew, type Person } from "@/stage/people";
import { BodyTouch, Follow, useScene } from "@/stage/stage";
import { Button } from "@/ui/button";
import { Haptic } from "@/ui/haptic";
import { Icon } from "@/ui/icon";
import { IconButton } from "@/ui/icon-button";
import { Pressable } from "@/ui/pressable";
import { Text, themedStyles } from "@/ui/theme";
import { DEFAULT_LOOK, dress, type Look, STARTERS } from "./look";
import {
  Dice,
  FaceTouch,
  type Tab,
  Tray,
  trayHeight,
  useFaceScene,
  usePicker,
} from "./picker";
import { usePageRoom } from "./room";

export type Mock =
  "body" | "face" | "settings" | "settings-new" | "home" | "friends";
const CREW = castCrew("me", ["1", "2", "3", "4"]);
const who = (id: string) => CREW.get(id) as Person;
/** Someone who never picked: one colour, and no guesses. */
const plain = (p: Person): Person => ({ ...p, head: "bare", face: null });
const starter = (i: number, figure: number): Look => ({
  ...(STARTERS[i] as Look),
  figure,
});

/** Walks the same way the app would: body, face, then the friends. */
export function MockFlow({
  first,
  tab: firstTab,
}: {
  first: Mock;
  tab?: Tab | undefined;
}) {
  const styles = useStyles();
  const [at, setAt] = useState(first === "settings-new" ? "settings" : first);
  // What the app would have saved. Null is someone who never picked.
  const [saved, setSaved] = useState<Look | null>(
    first === "settings" ? starter(0, 0) : null,
  );
  const picker = usePicker(saved ?? starter(0, 0));
  const [body, setBody] = useState<number | null>(null);
  const editing = first === "settings" || first === "settings-new";
  const skip = () => setAt("friends");
  return (
    <View style={styles.page}>
      <LookCanvas />
      {at === "body" && (
        <Body
          look={saved ?? DEFAULT_LOOK}
          chosen={body}
          onPick={(figure) => {
            setBody(figure);
            // A new body isn't something to undo on the next screen.
            picker.reset({ ...picker.look, figure });
          }}
          onNext={() => setAt("face")}
          {...(editing
            ? { onBack: () => setAt("settings") }
            : { onSkip: skip })}
        />
      )}
      {at === "face" && (
        <Face
          picker={picker}
          first={firstTab ?? "faces"}
          editing={editing}
          onBack={() => setAt("body")}
          onSkip={skip}
          onDone={() => {
            setSaved(picker.look);
            setAt(editing ? "settings" : "friends");
          }}
        />
      )}
      {at === "settings" && (
        <Settings
          look={saved}
          onEdit={() => {
            // Starts from what was saved, so leaving halfway changes nothing.
            picker.reset(saved ?? starter(0, 0));
            setBody(saved ? saved.figure : null);
            setAt("body");
          }}
        />
      )}
      {at === "home" && <Home onMake={() => setAt("body")} />}
      {at === "friends" && (
        <Friends you={first === "friends" ? undefined : saved} />
      )}
    </View>
  );
}

function Body({
  look,
  chosen,
  onPick,
  onNext,
  onBack,
  onSkip,
}: {
  look: Look;
  /** Nobody is picked for you. */
  chosen: number | null;
  onPick: (f: number) => void;
  onNext: () => void;
  /** Settings has Back, onboarding has Skip. */
  onBack?: () => void;
  onSkip?: () => void;
}) {
  const styles = useStyles();
  const room = usePageRoom();
  const scene = useMemo<Scene>(
    () => ({
      figures: [0, 1].map((f): FigureSpec => {
        const on = chosen === f;
        return {
          id: f ? "female" : "male",
          person: dress(who("me"), { ...look, figure: f }),
          at: [f ? 0.42 : -0.42, chosen === null ? -0.2 : on ? 0.25 : -0.7],
          yaw: f ? -0.25 : 0.25,
        };
      }),
      camera: { at: [0, 0.93, 0], height: 2.0, width: 1.68, pitch: 0.1 },
      room,
      inset: { top: 104, bottom: 112 },
      floor: { radius: 0 },
    }),
    [look, chosen, room],
  );
  useScene(scene);
  const pick = (f: number) => {
    if (f === chosen) return;
    Haptic.tick();
    onPick(f);
  };
  return (
    <>
      <View style={styles.bar}>
        <View style={[styles.side, { alignItems: "flex-start" }]}>
          {onBack && (
            <IconButton icon="arrow_back" label="Back" onPress={onBack} />
          )}
        </View>
        <Text style={styles.title} accessibilityRole="header">
          Pick a body
        </Text>
        <View style={styles.side}>
          {onSkip && (
            <Button label="Skip" kind="plain" haptic="none" onPress={onSkip} />
          )}
        </View>
      </View>
      <BodyTouch
        id={null}
        style={styles.fill}
        onPerson={(id) => pick(id === "female" ? 1 : 0)}
        onSwipe={(d) => pick(d < 0 ? 1 : 0)}
        onStep={(d) => pick(d > 0 ? 1 : 0)}
        label="Body"
        valueText={chosen === null ? "None" : chosen ? "Female" : "Male"}
      />
      {chosen !== null && (
        <Follow id={chosen ? "female" : "male"} point="feet" dy={14} width={40}>
          <Icon name="check" />
        </Follow>
      )}
      <View style={styles.foot}>
        <Button
          label="Next"
          kind="primary"
          haptic="none"
          disabled={chosen === null}
          onPress={onNext}
        />
      </View>
    </>
  );
}

function Face({
  picker,
  first,
  editing,
  onBack,
  onSkip,
  onDone,
}: {
  picker: ReturnType<typeof usePicker>;
  first: Tab;
  editing: boolean;
  onBack: () => void;
  onSkip: () => void;
  onDone: () => void;
}) {
  const styles = useStyles();
  const [tab, setTab] = useState<Tab>(first);
  useScene(
    useFaceScene(who("me"), picker.look, tab, {
      top: 56,
      bottom: trayHeight(tab) + 88 + 24,
    }),
  );
  return (
    <>
      <View style={styles.bar}>
        <View style={[styles.side, { alignItems: "flex-start" }]}>
          <IconButton icon="arrow_back" label="Back" onPress={onBack} />
        </View>
        <Text style={styles.title} accessibilityRole="header">
          {editing ? "Your look" : "Make your face"}
        </Text>
        <View style={styles.side}>
          {!editing && (
            <Button label="Skip" kind="plain" haptic="none" onPress={onSkip} />
          )}
        </View>
      </View>
      <View style={styles.fill}>
        <FaceTouch picker={picker} tab={tab} />
        <Dice picker={picker} />
      </View>
      <Tray picker={picker} tab={tab} onTab={setTab} />
      <View style={styles.foot}>
        <Button
          label={editing ? "Save" : "Done"}
          kind="primary"
          haptic="none"
          onPress={() => {
            Haptic.confirm();
            onDone();
          }}
        />
      </View>
    </>
  );
}

function Settings({ look, onEdit }: { look: Look | null; onEdit: () => void }) {
  const styles = useStyles();
  const room = usePageRoom();
  const scene = useMemo<Scene>(
    () => ({
      figures: [
        {
          id: "me",
          person: look ? dress(who("me"), look) : plain(who("me")),
          at: [0, 0],
          yaw: 0.3,
        },
      ],
      camera: { at: [0, 1.5, 0], height: 0.78, pitch: 0.02 },
      room,
      inset: { top: 100, bottom: 520 },
      floor: { radius: 0 },
    }),
    [look, room],
  );
  useScene(scene);
  return (
    <>
      <View style={styles.bar}>
        <View style={[styles.side, { alignItems: "flex-start" }]}>
          <IconButton icon="arrow_back" label="Back" onPress={() => {}} />
        </View>
        <Text style={styles.title}>Settings</Text>
        <View style={styles.side} />
      </View>
      <Pressable
        style={{
          height: 244,
          justifyContent: "flex-end",
          alignItems: "center",
        }}
        feedback="dim"
        haptic="none"
        onPress={onEdit}
        accessibilityRole="button"
        accessibilityLabel="Change your look"
        testID="edit-look"
      />
      <View style={styles.sheet}>
        <View style={{ alignItems: "center" }}>
          <Button label="Change look" haptic="none" onPress={onEdit} />
        </View>
        <Text style={styles.small}>Name your friends see</Text>
        <View style={styles.row}>
          <Text style={styles.name}>Sam</Text>
        </View>
        <View style={styles.row}>
          <Text style={styles.name}>Weights in</Text>
          <Text style={styles.small}>kg</Text>
        </View>
      </View>
    </>
  );
}

function Home({ onMake }: { onMake: () => void }) {
  const styles = useStyles();
  const room = usePageRoom();
  const [open, setOpen] = useState(true);
  const scene = useMemo<Scene>(
    () => ({
      figures: open
        ? [
            {
              id: "1",
              person: dress(who("1"), starter(2, 1)),
              at: [-0.36, -0.2],
              yaw: 0.2,
            },
            {
              id: "me",
              person: plain(who("me")),
              at: [0, 0.1],
              yaw: 0,
            },
            {
              id: "3",
              person: dress(who("3"), starter(1, 0)),
              at: [0.36, -0.2],
              yaw: -0.2,
            },
          ]
        : [],
      camera: { at: [0, 1.5, 0], height: 0.8, width: 1.1, pitch: 0.02 },
      room,
      inset: { top: 116, bottom: 500 },
      floor: { radius: 0 },
    }),
    [room, open],
  );
  useScene(scene);
  return (
    <>
      <View style={styles.bar}>
        <Text style={[styles.title, { textAlign: "left", paddingLeft: 16 }]}>
          Home
        </Text>
      </View>
      {open && (
        <View style={styles.card}>
          <View style={{ height: 232, alignItems: "flex-end" }}>
            <IconButton
              icon="close"
              label="Not now"
              onPress={() => setOpen(false)}
            />
          </View>
          <View style={styles.under}>
            <View style={styles.cardText}>
              <Text style={[styles.name, { flex: 1 }]}>Make this one you</Text>
              <Button label="Start" haptic="none" onPress={onMake} />
            </View>
          </View>
        </View>
      )}
      <View style={styles.sheet}>
        <Text style={styles.small}>Today</Text>
        <View style={styles.row}>
          <Text style={styles.name}>Push day</Text>
          <Text style={styles.small}>6 exercises</Text>
        </View>
        <View style={styles.row}>
          <Text style={styles.name}>Pull day</Text>
          <Text style={styles.small}>5 exercises</Text>
        </View>
      </View>
    </>
  );
}

const PEOPLE = [
  { id: "1", name: "Ria", what: "Squat", look: starter(2, 1), lift: "squat" },
  { id: "2", name: "Dev", what: "Trained legs yesterday", look: starter(1, 0) },
  { id: "3", name: "Mei", what: "Trained back on Monday", look: starter(5, 1) },
  { id: "4", name: "Theo", what: "Trained chest today", look: starter(4, 0) },
] as const;

/** Null is you after skipping. Undefined shows four friends and no you. */
function Friends({ you }: { you: Look | null | undefined }) {
  const styles = useStyles();
  const room = usePageRoom();
  // ?same=1 gives everyone one skin and one haircut, to see what the face alone does.
  const { same } = useLocalSearchParams<{ same?: string }>();
  const people = useMemo(
    () => [
      ...PEOPLE.slice(0, you === undefined ? 4 : 3).map((p) =>
        same
          ? {
              ...p,
              look: {
                ...p.look,
                skin: 3,
                hair: 0,
                hairColor: 0,
                beard: 0,
                glasses: 0,
                marks: 0,
              },
            }
          : p,
      ),
      ...(you !== undefined
        ? [{ id: "me", name: "You", what: "Trained chest today", look: you }]
        : []),
    ],
    [you, same],
  );
  const scene = useMemo<Scene>(
    () => ({
      figures: people.map(
        (p, i): FigureSpec => ({
          id: p.id,
          person: p.look ? dress(who(p.id), p.look) : plain(who(p.id)),
          at: [(i - 1.5) * 0.82, i === 0 ? 0.15 : -0.25],
          yaw: i === 0 ? 0.5 : -0.15,
          ...(i === 0 && {
            move: "squat" as const,
            motion: "reps" as const,
            ring: { progress: 1, tone: "heat" as const, pulse: true },
          }),
        }),
      ),
      camera: { at: [0, 0.98, 0], height: 2.15, width: 3.5, pitch: 0.16 },
      room,
      inset: { top: 60, bottom: 844 - 56 - 262 + 50 },
      floor: { radius: 0 },
    }),
    [room, people],
  );
  useScene(scene);
  return (
    <>
      <View style={styles.bar}>
        <Text style={[styles.title, { textAlign: "left", paddingLeft: 16 }]}>
          Friends
        </Text>
      </View>
      <View style={{ height: 262 }} />
      {people.map((p, i) => (
        <Follow key={p.id} id={p.id} point="feet" dy={16} width={90}>
          <Text style={{ fontSize: 15, fontWeight: "600" }}>{p.name}</Text>
          {i === 0 && <Text style={styles.small}>{p.what}</Text>}
        </Follow>
      ))}
      <ScrollView contentContainerStyle={styles.sheet}>
        {people.map((p) => (
          <View key={p.id} style={styles.row}>
            <View style={{ gap: 2 }}>
              <Text style={styles.name}>{p.name}</Text>
              <Text style={styles.small}>{p.what}</Text>
            </View>
          </View>
        ))}
      </ScrollView>
    </>
  );
}

const useStyles = themedStyles((c) => ({
  page: { flex: 1, backgroundColor: c.background },
  fill: { flex: 1 },
  bar: { height: 56, flexDirection: "row", alignItems: "center" },
  side: { width: 84, alignItems: "flex-end" },
  title: { flex: 1, fontSize: 18, fontWeight: "700", textAlign: "center" },
  foot: {
    backgroundColor: c.background,
    height: 88,
    paddingHorizontal: 16,
    paddingTop: 8,
  },
  sheet: {
    backgroundColor: c.background,
    minHeight: 640,
    paddingHorizontal: 16,
    paddingTop: 8,
    gap: 8,
  },
  row: {
    minHeight: 56,
    borderRadius: 12,
    paddingHorizontal: 16,
    paddingVertical: 8,
    backgroundColor: c.surface,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  name: { fontSize: 16, fontWeight: "600" },
  small: { fontSize: 13, color: c.muted },
  card: {},
  // Covers the stage, so shoulders don't show beside the card.
  under: { backgroundColor: c.background, paddingHorizontal: 16 },
  cardText: {
    backgroundColor: c.surface,
    borderRadius: 12,
    flexDirection: "row",
    alignItems: "center",
    padding: 16,
    gap: 12,
  },
}));
