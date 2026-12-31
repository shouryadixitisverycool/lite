import { Segmented } from "@/ui/segmented";
import { Card, Field } from "./page";
import { useProfileChoice } from "./use-profile-choice";

const NAME = "Who sees new workouts";

/** Who can see new workouts. A running or finished one keeps what it has. */
export function PrivacySection({
  saved,
  onSaved,
}: {
  /** What the local profile row says. */
  saved: boolean;
  /** Re-reads the profile, so `saved` shows the write. */
  onSaved: () => Promise<void>;
}) {
  const { value, error, pick } = useProfileChoice({
    saved,
    fields: (privateByDefault) => ({ privateByDefault }),
    onSaved,
  });
  return (
    <Card>
      <Field
        name={NAME}
        hint="Hold Finish to choose for just one."
        error={error}
      >
        <Segmented
          label={NAME}
          value={value ? "me" : "friends"}
          onChange={(v) => pick(v === "me")}
          options={[
            { value: "friends", label: "Friends" },
            { value: "me", label: "Only me", icon: "lock" },
          ]}
        />
      </Field>
    </Card>
  );
}
