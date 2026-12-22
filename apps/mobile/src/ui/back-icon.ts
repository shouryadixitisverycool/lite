/**
 * The header's back arrow, which native headers take as an image. Android
 * doesn't tint it on the first draw, so each mode has its own in the text
 * colour. iOS tints it.
 */
export const backIcon = {
  light: {
    type: "image",
    source: require("../../assets/images/back.png"),
  },
  dark: {
    type: "image",
    source: require("../../assets/images/back-dark.png"),
  },
} as const;
