import { setZen, useZen } from "@/workout/zen-store";
import { Divider, Row, Section, Toggle } from "./components";

/** The switches from Zen's first sheet, to change them later. */
export function ZenSection() {
  const { keepScreenOn, every } = useZen();
  return (
    <Section title="Zen mode" footer="Kept on this phone only.">
      <Row
        title="Keep screen on"
        right={
          <Toggle
            value={keepScreenOn}
            onValueChange={(on) => setZen({ keepScreenOn: on })}
            accessibilityLabel="Keep screen on in Zen"
          />
        }
      />
      <Divider />
      <Row
        title="Every workout"
        subtitle="Open workouts in Zen."
        right={
          <Toggle
            value={every}
            onValueChange={(on) => setZen({ every: on })}
            accessibilityLabel="Every workout in Zen"
          />
        }
      />
    </Section>
  );
}
