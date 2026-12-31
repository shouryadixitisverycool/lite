/// <reference types="expo/types" />
// Expo writes that line to expo-env.d.ts too, but CI doesn't have the file. It has the type of `require.context`.

import { useSyncExternalStore } from "react";
import type { Experiment } from "./experiment";

/** What the link says. Every value is text, as it is in the URL. */
export interface LabState {
  exp: string;
  /** "current", "before", or a version's letter. */
  v: string;
  data: string;
  scheme: string;
  theme: string;
  text: string;
  nav: string;
  /** Local time, so a link shows the same hour in every time zone. */
  now: string;
  /** An experiment's own switches. */
  [key: string]: string | undefined;
}

// The same defaults as `SWITCHES` in scripts/lab/switches.mjs.
const DEFAULTS: LabState = {
  exp: "sample",
  v: "current",
  data: "one",
  scheme: "light",
  theme: "lite",
  text: "1",
  nav: "material",
  now: "2026-12-30T17:40",
};

// Moving around in the app changes the URL, and a reload must not lose the switches. A window keeps its name.
const query = window.location.search.includes("exp=")
  ? window.location.search
  : window.name;
let state: LabState = {
  ...DEFAULTS,
  ...Object.fromEntries(new URLSearchParams(query)),
};
const remember = () => {
  window.name = new URLSearchParams(state as Record<string, string>).toString();
};
remember();

// scripts/lab/check-release.mjs looks for this text in a built app. It must be in every lab bundle and in no other.
const LAB_MARK = "lite-ui-lab-is-in-this-bundle";
Object.assign(window, { labMark: LAB_MARK });

const listeners = new Set<() => void>();
export const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};
export const labState = () => state;
export function setLabState(change: Partial<LabState>): void {
  state = { ...state, ...change };
  remember();
  for (const listener of listeners) listener();
}
export const useLabState = () =>
  useSyncExternalStore(subscribe, labState, labState);

const metas = require.context("./experiments", true, /^\.\/[^/]+\/index\.ts$/);

export function experimentNamed(name: string): Experiment | null {
  const file = `./${name}/index.ts`;
  return metas.keys().includes(file)
    ? (metas(file) as { default: Experiment }).default
    : null;
}

/** The value of one of your experiment's own `switches`. */
export function useSwitch(name: string): string {
  const now = useLabState();
  const known = experimentNamed(now.exp)?.switches?.[name];
  if (!known?.[0]) throw new Error(`${now.exp} has no switch called ${name}`);
  return now[name] ?? known[0];
}
