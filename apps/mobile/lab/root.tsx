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
  const waiting = data === "running" && !started && !workout;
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

  const file = `./${exp}/${v.toLowerCase()}.tsx`;
  if (v === "current" || v === "before") {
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
