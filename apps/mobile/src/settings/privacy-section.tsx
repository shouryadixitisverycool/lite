import { useRef, useState } from "react";
import { useAppStore } from "@/data/app-store";
import { Segmented } from "@/friends/components";
import { Text, themedStyles } from "@/ui/theme";
import { Block, Section } from "./components";
import { useMounted } from "./hooks";
import { saveProfile } from "./profile";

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
  const styles = useStyles();
  const app = useAppStore();
  const mounted = useMounted();
  // The choice tapped while its write is in flight, so it shows at once.
  const [pending, setPending] = useState<boolean | null>(null);
  const [error, setError] = useState<string | null>(null);
  const ticket = useRef(0);
  const isPrivate = pending ?? saved;

  const pick = async (next: boolean) => {
    if (next === isPrivate) return;
    const mine = ++ticket.current;
    setPending(next);
    setError(null);
    const r = await saveProfile(app, { privateByDefault: next });
    if (r.ok) await onSaved();
    // Only the latest tap decides what shows.
    if (!mounted.current || mine !== ticket.current) return;
    setPending(null);
    if (!r.ok) setError(r.message);
  };

  return (
    <Section title="Privacy">
      <Block>
        <Text style={styles.title}>Who can see your workouts</Text>
        <Segmented
          label="Who can see your workouts"
          value={isPrivate ? "me" : "friends"}
          onChange={(v) => void pick(v === "me")}
          options={[
            { value: "friends", label: "Friends" },
            { value: "me", label: "Only me", icon: "lock" },
          ]}
        />
        <Text style={styles.muted}>
          For new workouts. Hold Finish to choose for just one.
        </Text>
        {error ? (
          <Text style={styles.error} accessibilityRole="alert">
            {error}
          </Text>
        ) : null}
      </Block>
    </Section>
  );
}

const useStyles = themedStyles((c) => ({
  title: { fontSize: 16, fontWeight: "500" },
  muted: { fontSize: 13, color: c.muted },
  error: { fontSize: 14, color: c.error },
}));
