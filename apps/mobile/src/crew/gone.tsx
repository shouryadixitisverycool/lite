import { useMemo } from "react";
import { View } from "react-native";
import type { CameraSpec, FigureSpec } from "@/stage/engine";
import { Bar, T } from "@/ui/kit";
import { useCrew } from "./crew-store";
import { Place } from "./place";

const CAMERA: CameraSpec = {
  at: [0, 0.94, 0],
  height: 2.4,
  width: 1.6,
  pitch: 0.1,
};

/** Someone or something that isn't there any more: an empty outline where it stood. */
export function Gone({
  title,
  message,
  action = "Back",
  onBack,
}: {
  title: string;
  message?: string | undefined;
  action?: string | undefined;
  onBack: () => void;
}) {
  const { me } = useCrew();
  const figures = useMemo<FigureSpec[]>(
    () => [{ id: "gone", person: me, at: [0, 0], ghost: true }],
    [me],
  );
  return (
    <Place
      person={null}
      figures={figures}
      camera={CAMERA}
      open={0.62}
      back={action !== "Back"}
      onBack={onBack}
    >
      <View style={{ gap: 14 }}>
        <T as="big" accessibilityRole="header">
          {title}
        </T>
        {message ? <T tone="soft">{message}</T> : null}
        <Bar label={action} onPress={onBack} />
      </View>
    </Place>
  );
}
