// A reaction is a high five: you walk up to them and your hands meet.
import type { FigureSpec } from "@/stage/engine";
import { stage } from "@/stage/engine";
import type { Person } from "@/stage/people";
import { Haptic } from "@/ui/haptic";
import type { Heat } from "./heat";

/** Hands meet this long after the swing starts. */
const CONTACT_MS = 240;

/** Two people facing each other with a hand up, around a spot on the floor. */
export function meeting(
  me: { person: Person; heat: Heat },
  them: { person: Person; heat: Heat },
  at: readonly [number, number] = [0, 0],
): FigureSpec[] {
  return [
    {
      id: me.person.id,
      person: me.person,
      heat: me.heat,
      at: [at[0] - 0.43, at[1] - 0.33],
      yaw: Math.PI / 2 - 0.12,
      move: "offer",
    },
    {
      id: them.person.id,
      person: them.person,
      heat: them.heat,
      at: [at[0] + 0.43, at[1] + 0.35],
      yaw: -Math.PI / 2 - 0.12,
      move: "offer",
    },
  ];
}

/** The slap, once both are standing there. Feels right away if nothing moves. */
export function slap(a: string, b: string, afterMs = 0) {
  setTimeout(
    () => {
      stage.play(a, "five");
      stage.play(b, "five");
      setTimeout(Haptic.slap, stage.calm ? 0 : CONTACT_MS);
    },
    stage.calm ? 0 : afterMs,
  );
}
