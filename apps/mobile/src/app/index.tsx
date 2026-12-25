import { usePathname, useRouter } from "expo-router";
import { useEffect, useRef } from "react";
import { HomeScreen } from "@/history/home-screen";
import { useActiveWorkout } from "@/workout/active-workout";
import { useStartWorkout } from "@/workout/use-start-workout";

/** Home. A running workout opens on top of it at launch, and the in-progress bar returns to it. */
export default function IndexScreen() {
  const router = useRouter();
  const pathname = usePathname();
  const { workout } = useActiveWorkout();
  const start = useStartWorkout();
  const launched = useRef(false);

  // At launch, a workout still running opens straight away, as it did before you could leave it.
  // Not under a deep link: home is only its anchor then, and the link's screen stays on top.
  useEffect(() => {
    if (workout === undefined || launched.current) return;
    launched.current = true;
    if (workout && pathname === "/") router.push("/workout");
  }, [workout, router, pathname]);

  if (workout === undefined) return null;
  // While a workout runs, the in-progress bar takes Start's place.
  return <HomeScreen onStart={workout ? undefined : start} />;
}
