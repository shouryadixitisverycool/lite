import { useRouter } from "expo-router";
import { editLift, type Lift, workout } from "../../menus/store";

/** The open exercise, and what its menu does with it. */
export function useLift() {
  const { lifts, open } = workout.use();
  const router = useRouter();
  const index = lifts.findIndex((l) => l.id === open);
  const lift: Lift | null = lifts[index] ?? null;
  return {
    lift,
    index,
    count: lifts.length,
    setRest: (rest: number | null) => lift && editLift(lift.id, { rest }),
    // Every one opens the squat's page, which the app's library has.
    openDetails: () =>
      router.push("/exercises/d2bf3b97-9c80-50e3-be1f-85fc78b65e3c"),
  };
}
