import { usePathname, useRouter } from "expo-router";
import { useEffect, useRef } from "react";
import { useAppStore } from "@/data/app-store";
import { writeLocal } from "@/data/write";
import { HomeScreen } from "@/history/home-screen";
import { notify } from "@/settings/confirm";
import { useActiveWorkout } from "@/workout/active-workout";

/** Home. A running workout opens on top of it at launch, and the in-progress bar returns to it. */
export default function IndexScreen() {
  const app = useAppStore();
  const router = useRouter();
  const pathname = usePathname();
  const { workout, refresh } = useActiveWorkout();
  const starting = useRef(false);
  const launched = useRef(false);

  // At launch, a workout still running opens straight away, as it did before you could leave it.
  // Not under a deep link: home is only its anchor then, and the link's screen stays on top.
  useEffect(() => {
    if (workout === undefined || launched.current) return;
    launched.current = true;
    if (workout && pathname === "/") router.push("/workout");
  }, [workout, router, pathname]);

  const start = () => {
    // A second tap before the re-read must not start a second write.
    if (starting.current) return;
    starting.current = true;
    void writeLocal(app, (tx) =>
      app.actions.startWorkout(
        tx,
        app.ownerId,
        app.newId(),
        new Date().toISOString(),
      ),
    )
      .then(refresh)
      .then(() => router.push("/workout"))
      .catch((e: unknown) => notify("Couldn't start workout", String(e)))
      .finally(() => {
        starting.current = false;
      });
  };

  if (workout === undefined) return null;
  // While a workout runs, the in-progress bar takes Start's place.
  return <HomeScreen onStart={workout ? undefined : start} />;
}
