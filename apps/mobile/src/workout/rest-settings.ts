import { DEFAULT_REST_SECONDS, type Uuid } from "@lite/core";
import Storage from "expo-sqlite/kv-store";
import { makeQueue } from "./saved-rest";

/** How rests behave, from Settings. On this phone only: the profile that syncs has no fields for them. */
export interface RestSettings {
  /** Off: no set starts a rest, and the workout has no rest strip. */
  on: boolean;
  /** The rest of an exercise without its own. */
  defaultSeconds: number;
  /** The rest last picked for an exercise in a workout, by exercise. 0 is off. A routine's own rest wins over it. */
  exercises: Readonly<Record<Uuid, number>>;
  sound: boolean;
  vibration: boolean;
  /** Three one-second pulses in place of two short ones. */
  longVibration: boolean;
  /** Repeats the notification's alert until someone reacts to it. */
  keepRinging: boolean;
  /** Until the rest is over, on any screen of the app. */
  keepScreenOn: boolean;
}

// AlertSettings in modules/rest-notification has the same alert defaults.
export const REST_SETTINGS: RestSettings = {
  on: true,
  defaultSeconds: DEFAULT_REST_SECONDS,
  exercises: {},
  sound: false,
  vibration: true,
  longVibration: false,
  keepRinging: false,
  keepScreenOn: false,
};

/** The longest rest the protocol takes for an exercise, so the default gets no longer either. */
export const MAX_REST_S = 3600;

const KEY = "restSettings";
const inOrder = makeQueue();

const read = async (): Promise<RestSettings> => ({
  ...REST_SETTINGS,
  ...JSON.parse((await Storage.getItem(KEY)) ?? "{}"),
});
const write = (settings: RestSettings) =>
  Storage.setItem(KEY, JSON.stringify(settings));

export const loadRestSettings = () => inOrder(read);

export const saveRestSettings = (settings: RestSettings) =>
  inOrder(() => write(settings));

/** For signing out or in to another account, which starts without them. The other settings belong to the phone. */
export const forgetExerciseRests = () =>
  inOrder(async () => {
    const settings = await read();
    if (Object.keys(settings.exercises).length > 0)
      await write({ ...settings, exercises: {} });
  });
