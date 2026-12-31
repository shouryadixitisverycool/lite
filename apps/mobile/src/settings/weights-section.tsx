import { useRouter } from "expo-router";
import { useAppStore } from "@/data/app-store";
import { Segmented } from "@/ui/segmented";
import { Row } from "./components";
import { Card, Field, Rows } from "./page";
import { useProfileChoice } from "./use-profile-choice";

/** kg or lb, which syncs to your other devices, and the way to your gym's bars and plates. */
export function WeightsSection({ onSaved }: { onSaved: () => Promise<void> }) {
  const app = useAppStore();
  const router = useRouter();
  const { value, error, pick } = useProfileChoice({
    saved: app.weightUnit,
    fields: (weightUnit) => ({ weightUnit }),
    onSaved,
  });
  return (
    <Card>
      <Field
        name="Weight unit"
        hint="Logged sets keep the same weight."
        error={error}
      >
        <Segmented
          label="Weight unit"
          value={value}
          onChange={pick}
          options={[
            { value: "kg", label: "kg", spoken: "Kilograms" },
            { value: "lb", label: "lb", spoken: "Pounds" },
          ]}
        />
      </Field>
      <Rows>
        <Row
          title="Bars and plates"
          chevron
          onPress={() => router.push("/settings/gym")}
        />
      </Rows>
    </Card>
  );
}
