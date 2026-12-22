import type { TextStyle } from "react-native";

/** Archivo faces, built in by the expo-font plugin (app.json). Each name is the file name and the PostScript name, so it works on Android and iOS. */
export const fonts = {
  regular: "Archivo-Regular",
  semiBold: "Archivo-SemiBold",
  condensed: "ArchivoExtraCondensed-Bold",
} as const;

/** The type roles from the UI v1 spec. Colour comes from `muted` for `small` and `minimum`, `ink` otherwise. */
export const roles = {
  readout: { fontFamily: fonts.condensed, fontSize: 88 },
  timer: { fontFamily: fonts.condensed, fontSize: 64 },
  date: { fontFamily: fonts.condensed, fontSize: 30 },
  title: { fontFamily: fonts.semiBold, fontSize: 24 },
  heading: { fontFamily: fonts.semiBold, fontSize: 18 },
  value: { fontFamily: fonts.semiBold, fontSize: 20 },
  body: { fontFamily: fonts.regular, fontSize: 16 },
  small: { fontFamily: fonts.regular, fontSize: 14 },
  minimum: { fontFamily: fonts.regular, fontSize: 13 },
} satisfies Record<string, TextStyle>;

export type TextRole = keyof typeof roles;

/**
 * Turns a flattened text style into one that names a real Archivo face.
 * On a regular-width face, a `fontWeight` of 600 or more picks SemiBold and a
 * lighter one picks Regular. The weight is then dropped, because Android fakes
 * bold on a single-face font family.
 */
export function withFace(style: TextStyle): TextStyle {
  const { fontWeight, ...rest } = style;
  if (rest.fontFamily === fonts.condensed) return rest;
  const semiBold =
    fontWeight === undefined
      ? rest.fontFamily === fonts.semiBold
      : fontWeight === "bold" || Number(fontWeight) >= 600;
  return { ...rest, fontFamily: semiBold ? fonts.semiBold : fonts.regular };
}
