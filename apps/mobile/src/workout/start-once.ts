let starting = false;

/**
 * One guard for every way to start a workout. The One UI bar's button is on
 * screen beside the Start buttons of Home and Routines, and two of them tapped
 * in a row must not open the workout twice. The second call does nothing.
 */
export async function startOnce(start: () => Promise<void>): Promise<void> {
  if (starting) return;
  starting = true;
  try {
    await start();
  } finally {
    starting = false;
  }
}
