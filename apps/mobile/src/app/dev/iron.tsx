import { Stack, useIsFocused, useLocalSearchParams } from "expo-router";
import { useEffect, useState } from "react";
import { Pressable, View } from "react-native";
import { PLATES } from "@/iron/load";
import { type NodeSpec, stage } from "@/iron/stage";
import { StageView } from "@/iron/stage-view";
import { useColorScheme } from "@/ui/color-scheme";

const kg = PLATES.kg;

/** Dev only: the equipment on one page, to judge shapes and light. */
const PAGES: readonly (() => NodeSpec[])[] = [
  () => {
    const load = [25, 20, 10, 5, 2.5, 1.25];
    let x = 0;
    const plates = load.map((v, i): NodeSpec => {
      const spec =
        kg.find((p) => p.value === v) ?? (kg[0] as (typeof kg)[number]);
      const at = x;
      x += spec.t + 0.015;
      return {
        id: `p${i}`,
        parent: "bar",
        model: { kind: "plate", spec },
        pos: [at, 0, 0],
        from: { pos: [at + 3, 0, 0], fade: 0 },
      };
    });
    return [
      {
        id: "bar",
        model: { kind: "bar", label: "20" },
        pos: [150, 330, 0],
        rot: [0.06, -0.95, 0.05],
        size: 150,
        from: { pos: [150, -200, 0] },
        shadow: { y: 560, w: 190 },
      },
      ...plates,
      { id: "clip", parent: "bar", model: { kind: "clip" }, pos: [x, 0, 0] },
      ...kg.map(
        (spec, i): NodeSpec => ({
          id: `t${i}`,
          model: { kind: "plate", spec },
          pos: [40 + i * 52, 720, 0],
          rot: [0, -1.05, 0],
          size: 52,
          shadow: { y: 772, w: 34 },
        }),
      ),
    ];
  },
  () => [
    {
      id: "db",
      model: { kind: "dumbbell", weight: 32, heavy: 0.55 },
      pos: [130, 200, 0],
      rot: [0.3, -0.7, 0],
      size: 95,
      shadow: { y: 300, w: 130 },
    },
    {
      id: "db2",
      model: { kind: "dumbbell", weight: 8, heavy: 0.15 },
      pos: [310, 200, 0],
      rot: [0.3, -0.7, 0],
      size: 95,
      shadow: { y: 260, w: 90 },
    },
    {
      id: "kb",
      model: { kind: "kettlebell", kg: 24, label: "24" },
      pos: [100, 430, 0],
      rot: [0.12, -0.35, 0],
      size: 85,
      shadow: { y: 500, w: 90 },
    },
    {
      id: "kb2",
      model: { kind: "kettlebell", kg: 12, label: "12" },
      pos: [270, 440, 0],
      rot: [0.12, 0.3, 0],
      size: 85,
      shadow: { y: 500, w: 80 },
    },
    {
      id: "ball",
      model: { kind: "ball", weight: 6, heavy: 0.4 },
      pos: [100, 650, 0],
      rot: [0, -0.3, 0],
      size: 80,
      shadow: { y: 720, w: 90 },
    },
    {
      id: "band",
      model: { kind: "band", heavy: 0.3 },
      pos: [230, 640, 0],
      rot: [0, 0.5, 0.2],
      size: 80,
    },
    {
      id: "bell",
      model: { kind: "bell" },
      pos: [325, 560, 0],
      rot: [0.12, 0, 0.12],
      size: 90,
    },
  ],
  () => [
    {
      id: "rodL",
      model: { kind: "rod", length: 4 },
      pos: [130, 330, -10],
      size: 90,
    },
    {
      id: "rodR",
      model: { kind: "rod", length: 4 },
      pos: [230, 330, -10],
      size: 90,
    },
    ...Array.from(
      { length: 12 },
      (_, i): NodeSpec => ({
        id: `s${i}`,
        model: { kind: "slab", label: String((i + 1) * 5), on: i < 5 },
        pos: [180, 150 + i * 34 - (i < 5 ? 26 : 0), 0],
        rot: [0.12, -0.4, 0],
        size: 110,
      }),
    ),
    {
      id: "pin",
      model: { kind: "pin" },
      pos: [195, 260, 55],
      rot: [0.1, -0.4, 0],
      size: 85,
    },
    {
      id: "tag",
      model: { kind: "tag" },
      pos: [195, 700, 0],
      rot: [0.2, -0.3, -0.06],
      size: 80,
    },
  ],
  () => [
    {
      id: "peg",
      model: { kind: "peg", height: 2.2 },
      pos: [120, 420, 0],
      rot: [0.32, 0, 0],
      size: 90,
      shadow: { y: 425, w: 120 },
    },
    ...[0.9, 0.95, 0.8, 0.6].map(
      (r, i): NodeSpec => ({
        id: `d${i}`,
        parent: "peg",
        model: {
          kind: "disc",
          r,
          t: 0.26,
          color: ["#C8202B", "#C8202B", "#1D58B7", "#1F8A4C"][i] as string,
          brass: i === 1,
        },
        pos: [0, -i * 0.28, 0],
      }),
    ),
    {
      id: "beam",
      model: { kind: "beam" },
      pos: [195, 560, 0],
      rot: [0.1, 0.1, 0.12],
      size: 55,
    },
    {
      id: "hook",
      model: { kind: "hook" },
      pos: [300, 330, 0],
      rot: [0.1, -0.5, 0],
      size: 70,
    },
    {
      id: "crate",
      model: { kind: "crate" },
      pos: [195, 720, 0],
      rot: [0.35, -0.5, 0],
      size: 60,
    },
    {
      id: "belt",
      model: { kind: "belt" },
      pos: [270, 180, 0],
      rot: [0.2, 0, 0],
      size: 60,
    },
  ],
];

export default function IronGallery() {
  const start = Number(useLocalSearchParams<{ page?: string }>().page ?? 0);
  const [page, setPage] = useState(start);
  const dark = useColorScheme() === "dark";
  const focused = useIsFocused();
  useEffect(() => {
    if (!focused) return;
    stage.theme(dark, dark ? "#17191B" : "#CDD3D6");
    stage.set(PAGES[page % PAGES.length]?.() ?? []);
  }, [page, dark, focused]);
  return (
    <View style={{ flex: 1 }}>
      <Stack.Screen options={{ headerShown: false }} />
      <StageView />
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Next"
        style={{ flex: 1 }}
        onPress={() => setPage((p) => p + 1)}
      />
    </View>
  );
}
