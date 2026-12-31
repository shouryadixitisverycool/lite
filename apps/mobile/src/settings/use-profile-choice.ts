import type { WeightUnit } from "@lite/core";
import { useRef, useState } from "react";
import { useAppStore } from "@/data/app-store";
import { notify } from "./confirm";
import { useMounted } from "./hooks";
import { type ProfileFields, saveProfile } from "./profile";

/** One choice in the profile. It shows a tap at once, while the write is still in flight. */
export function useProfileChoice<T extends WeightUnit | boolean>({
  saved,
  fields,
  onSaved,
}: {
  /** What the local profile says. */
  saved: T;
  fields: (value: T) => ProfileFields;
  /** Re-reads the profile, so `saved` shows the write. */
  onSaved: () => Promise<void>;
}) {
  const app = useAppStore();
  const mounted = useMounted();
  const [pending, setPending] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const ticket = useRef(0);
  const value = pending ?? saved;

  const pick = async (next: T) => {
    if (next === value) return;
    const mine = ++ticket.current;
    setPending(next);
    setError(null);
    const r = await saveProfile(app, fields(next));
    if (r.ok) await onSaved();
    // Only the latest tap decides what shows.
    if (mine !== ticket.current) return;
    if (!mounted.current) {
      if (!r.ok) notify("Couldn't save that setting", "Try again.");
      return;
    }
    setPending(null);
    if (!r.ok) setError(r.message);
  };
  return { value, error, pick: (next: T) => void pick(next) };
}
