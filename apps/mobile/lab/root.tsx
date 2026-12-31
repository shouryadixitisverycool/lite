import { ExpoRoot } from "expo-router";
import { ctx } from "expo-router/_ctx";
import { type ComponentType, useEffect, useState } from "react";
import { View } from "react-native";
import {
  SafeAreaInsetsContext,
  useSafeAreaInsets,
} from "react-native-safe-area-context";
import { useAppStore } from "@/data/app-store";
import { Text } from "@/ui/theme";
import { useActiveWorkout } from "@/workout/active-workout";
import { lab } from "./boot";
import { seedRunningWorkout } from "./seed";
import { experimentNamed, labState, useLabState } from "./state";

const versions = require.context(
  "./experiments",
  true,
  /^\.\/[^/]+\/[a-z]\.tsx$/,
);

/** A phone's status bar and gesture bar. The lab page draws its own controls in the first. */
const INSETS = { top: 36, bottom: 24, left: 0, right: 0 };

/** The workout page closes itself without a workout, so there every `data` has one. */
const NEEDS_WORKOUT = experimentNamed(labState().exp)?.route === "workout";

const LAYOUT = "./_layout.tsx";
const routeFile = `./${experimentNamed(labState().exp)?.route}.tsx`;
const screenIn = (file: string) =>
  (ctx(file) as { default: ComponentType }).default;

function LabLayout() {
  const Layout = screenIn(LAYOUT);
  return (
    <SafeAreaInsetsContext value={INSETS}>
      <Layout />
    </SafeAreaInsetsContext>
  );
}

/** Takes the route's place, and shows the version the link asks for. */
function LabScreen() {
  const { exp, v, data } = useLabState();
  const { store, ownerId } = useAppStore();
  const { workout, refresh } = useActiveWorkout();
  // Home opens a workout that runs at launch. This one starts after that, so you stay here and see the bar.
  const [started, setStarted] = useState(false);
  const waiting = (data === "running" || NEEDS_WORKOUT) && !started && !workout;
  useEffect(() => {
    if (workout) setStarted(true); // Once only, so you can finish it.
    if (workout !== null || !waiting) return;
    void store
      .transaction((tx) => seedRunningWorkout(tx, ownerId, Date.now()))
      .then(refresh);
  }, [workout, waiting, store, ownerId, refresh]);
  useEffect(() => {
    if (workout === undefined || waiting) return;
    const timer = setTimeout(() => {
      lab.ready = true;
    }, 300);
    return () => clearTimeout(timer);
  }, [workout, waiting]);

  const loading = workout === undefined;
  const own = v === "current" || v === "before";
  const experiment = experimentNamed(exp);
  const opens = own || experiment?.opensAll ? experiment?.opens : undefined;
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new version starts over.
  useEffect(() => {
    if (!opens || waiting || loading) return;
    const steps = typeof opens === "string" ? [opens] : opens;
    let next = 0;
    // The page draws its exercises a moment later, so look until the button is there.
    const timer = setInterval(() => {
      // A later one that's there already, like a rest that runs, makes the ones before it needless.
      for (let i = steps.length - 1; i >= next; i--) {
        const label = JSON.stringify(steps[i]);
        const button =
          document.querySelector<HTMLElement>(`[aria-label=${label}]`) ??
          document.querySelector<HTMLElement>(`[aria-label^=${label}]`);
        if (!button) continue;
        button.scrollIntoView({ block: "nearest" }); // Large text can push it off the screen.
        button.click();
        next = i + 1;
        break;
      }
      if (next === steps.length) clearInterval(timer);
    }, 100);
    return () => clearInterval(timer);
  }, [v, opens, waiting, loading]);

  const file = `./${exp}/${v.toLowerCase()}.tsx`;
  // The app's workout page, and a copy of it, leaves when there's no workout.
  if (NEEDS_WORKOUT && !workout && (own || experiment?.opensAll)) return null;
  if (own) {
    const Current = screenIn(routeFile);
    return <Current />;
  }
  if (!versions.keys().includes(file)) return <Missing name={`${exp} ${v}`} />;
  const Version = (versions(file) as { default: ComponentType }).default;
  return <Version key={file} />;
}

function Missing({ name }: { name: string }) {
  const { top } = useSafeAreaInsets();
  return (
    <View style={{ padding: 16, paddingTop: 16 + top }}>
      <Text>There is no {name} in this lab.</Text>
    </View>
  );
}

const context = Object.assign((file: string) => {
  if (file === LAYOUT) return { ...ctx(file), default: LabLayout };
  if (file === routeFile) return { ...ctx(file), default: LabScreen };
  return ctx(file);
}, ctx);

export function LabRoot() {
  return <ExpoRoot context={context} />;
}
